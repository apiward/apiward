/** `apiward drift`: whether the description that a portal or an API publishes is the one that was reviewed. */
import { createHash } from "node:crypto";
import { diffApis, encodePointer, HostError, visible, type ApiGraph, type DiffResult, type Document, type FormatPack, type Host, type Node, type PointerSegment } from "@apiward/engine";
import { isOpenApiGraph } from "@apiward/format-openapi";
import { pickPack } from "./diff.ts";

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
const MOST_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const SHOWN = 20;

/** Why there is nothing to compare: an address that isn't used, can't be reached, or has something else. */
export class DriftProblem extends Error {}

export interface Published {
  /** Without its query, which can have a token. */
  readonly url: string;
  readonly text: string;
  /** SHA-256 of the bytes. */
  readonly digest: string;
}

export interface DriftReport {
  readonly api: string;
  readonly url: string;
  readonly digest: string;
  /** Nothing differs, or only how it is written, such as YAML instead of JSON. */
  readonly same: boolean;
  /** From the reviewed description to the published one. */
  readonly result: DiffResult;
  /** The reviewed description has several files. */
  readonly split: boolean;
  /** All places with another value, also those that say nothing about compatibility, such as examples. If `split`, only those outside of paths and components. */
  readonly places: { readonly count: number; readonly first: readonly string[] };
}

export interface FetchOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly allowHttp?: boolean;
  readonly mostBytes?: number;
  readonly timeoutMs?: number;
}

export async function fetchPublished(address: string, { headers = {}, allowHttp = false, mostBytes = MOST_BYTES, timeoutMs = TIMEOUT_MS }: FetchOptions = {}): Promise<Published> {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  // The address itself isn't repeated in these: it can have a password in it
  if (url === undefined || !["http:", "https:"].includes(url.protocol)) throw new DriftProblem("the address of the published description must start with https://");
  if (url.username !== "" || url.password !== "") throw new DriftProblem("the address has a user name or password in it; pass credentials with --header, from an environment variable");
  const shown = `${url.origin}${url.pathname}`;
  if (url.protocol === "http:" && !allowHttp && !LOOPBACK.test(url.hostname)) throw new DriftProblem(`${shown} isn't encrypted, so anybody on the way can change it; use https://, or --allow-http`);
  const signal = AbortSignal.timeout(timeoutMs);
  const unreachable = (err: unknown) => {
    if (signal.aborted) return new DriftProblem(`${shown} didn't answer completely within ${timeoutMs / 1000} seconds`);
    const { code } = ((err as Error).cause ?? {}) as { code?: unknown };
    return new DriftProblem(`${shown} can't be reached${typeof code === "string" ? ` (${code})` : ""}`);
  };
  const sent = new Headers({ accept: "application/json, application/yaml;q=0.9, */*;q=0.5" });
  for (const [name, value] of Object.entries(headers)) sent.set(name, value);
  let res: Response;
  try {
    res = await fetch(url, { headers: sent, redirect: "manual", signal });
  } catch (err) {
    throw unreachable(err);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    // It could lead anywhere, with the credentials
    if (res.status >= 300 && res.status < 400) throw new DriftProblem(`${shown} answered ${res.status}, a redirect, which isn't followed; use the address that it leads to`);
    throw new DriftProblem(`${shown} answered ${res.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > mostBytes) break;
      chunks.push(chunk);
    }
  } catch (err) {
    throw unreachable(err);
  }
  if (size > mostBytes) throw new DriftProblem(`${shown} is larger than ${Math.floor(mostBytes / 1024 / 1024)} MB`);
  const bytes = Buffer.concat(chunks);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DriftProblem(`${shown} isn't UTF-8 text`);
  }
  return { url: shown, text, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
}

export async function compareWithPublished(reviewed: { readonly id: string; readonly entry: string; readonly format?: string | undefined }, published: Published, packs: readonly FormatPack[], host: Host, options: { readonly today: string; readonly root: string }): Promise<DriftReport> {
  let text: string;
  try {
    text = await host.readText(reviewed.entry);
  } catch (err) {
    throw new DriftProblem((err as Error).message);
  }
  const pack = await pickPack(packs, host, reviewed.format, reviewed.entry);
  if (pack === undefined) throw new DriftProblem(`${reviewed.id} isn't an API description that Apiward can read`);
  const home = homeOf(reviewed.entry, published);
  const there: Host = {
    readText: async (uri) => {
      if (uri === home) return published.text;
      throw new HostError("not-found", uri, "Apiward doesn't fetch what a published description refers to");
    },
  };
  // An error page with status 200 isn't an empty API
  const nothing = new DriftProblem(`${published.url} has no ${pack.id} description`);
  if ((await pickPack([pack], there, undefined, home)) === undefined) throw nothing;
  const [before, after] = [await pack.assemble(reviewed.entry, host), await pack.assemble(home, there)];
  if (after.entry !== undefined && isEmpty(after.entry.root)) throw nothing;
  // What is in the files of a split description is somewhere else in the published one, so they have to be complete
  const split = before.documents.size > 1;
  for (const [graph, entry, name] of [[before, reviewed.entry, reviewed.id], [after, home, published.url]] as const) {
    // A repeated key too: some tools take the first value, others the last. The same text has the same mistakes
    const wrong = graph.diagnostics.find((d) => (d.severity ?? "error") === "error" && !(d.uri === entry && graph.documents.has(entry) && text === published.text));
    const [missing] = split && isOpenApiGraph(graph) ? graph.missing : [];
    const why = wrong?.message ?? (missing === undefined ? undefined : `it refers to ${missing.split("/").pop()}, ${graph === after ? "which isn't fetched; publish it as one file" : "which doesn't exist"}`);
    if (why !== undefined) throw new DriftProblem(`${name} can't be read completely, so it can't be compared: ${why}`);
  }
  const places = placesOf(before, after, split);
  // With the same content there is nothing to compare, also if a reference leads nowhere in both
  const compared = diffApis(before, !split && places.count === 0 ? before : after, pack, { lineage: "same-version", today: options.today, root: options.root, descriptions: true });
  if (compared.toolErrors.length > 0) throw new DriftProblem(`${reviewed.id} can't be compared with ${published.url}, where "base" is the reviewed description and "new" the published one: ${compared.toolErrors.join("; ")}`);
  const result = { ...compared, changes: compared.changes.map((c) => (c.after?.uri === home ? { ...c, after: { ...c.after, uri: published.url } } : c)) };
  return { api: reviewed.id, url: published.url, digest: published.digest, same: result.changes.length === 0 && places.count === 0, split, result, places };
}

/**
 * Where the published text is while it is compared. Not its address: a reference to another file on that computer is
 * as remote as it is in the reviewed description. With the name of the reviewed file, by which it can refer to itself.
 */
function homeOf(entry: string, { url, text }: Published): string {
  const name = entry.split("/").pop() as string;
  const isJson = /^[\s\uFEFF]*[{[]/.test(text);
  return `https://published.invalid${/\.json$/i.test(name) && !isJson ? "/published.yaml" : name.includes(".") ? `/${name}` : new URL(url).pathname}`;
}

/** Where a split description has references, and a published one what they lead to. */
const PUT_TOGETHER = new Set(["paths", "webhooks", "components", "definitions", "parameters", "responses"]);

function placesOf(before: ApiGraph, after: ApiGraph, split: boolean): DriftReport["places"] {
  const [a, b] = [before, after].map((g) => valueOf((g.entry as Document).root));
  if (!split) return differences(a, b);
  const rest = (value: unknown) => Object.fromEntries(Object.entries(value as object).filter(([key]) => !PUT_TOGETHER.has(key)));
  return differences(rest(a), rest(b));
}

/** GraphQL takes an answer in JSON for a query, which it skips: a schema without types is left. */
const isEmpty = (root: Node) => root.kind === "object" && root.entries.every(({ value }) => value.kind === "object" && value.entries.length === 0);

/** Like `toValue`, but with each of several entries that have the same name, such as two `extend type Query`. */
function valueOf(node: Node): unknown {
  if (node.kind === "scalar") return node.value;
  if (node.kind === "array") return node.items.map(valueOf);
  const out = new Map<string, unknown>();
  const seen = new Map<string, number>();
  for (const { key, value } of node.entries) {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    out.set(n === 1 ? key : `${key} (${n})`, valueOf(value));
  }
  return Object.fromEntries(out);
}

interface Step { readonly key: PointerSegment; readonly up: Step | undefined }

/** Without recursion: a published description can be nested as deeply as somebody likes. */
export function differences(before: unknown, after: unknown): { count: number; first: string[] } {
  const first: string[] = [];
  let count = 0;
  const left: { a: unknown; b: unknown; at: Step | undefined }[] = [{ a: before, b: after, at: undefined }];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const { a, b, at } = next;
    if (Object.is(a, b)) continue;
    const both = typeof a === "object" && typeof b === "object" && a !== null && b !== null && Array.isArray(a) === Array.isArray(b);
    if (both && (!Array.isArray(a) || a.length === (b as unknown[]).length)) {
      const [x, y] = [a, b] as [Record<string, unknown>, Record<string, unknown>];
      const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].reverse();
      const has = (o: object, key: string) => (Object.hasOwn(o, key) ? (o as Record<string, unknown>)[key] : MISSING);
      for (const key of keys) left.push({ a: has(x, key), b: has(y, key), at: { key: Array.isArray(a) ? Number(key) : key, up: at } });
      continue;
    }
    count++;
    if (first.length < SHOWN) {
      const path: PointerSegment[] = [];
      for (let s = at; s !== undefined; s = s.up) path.push(s.key);
      first.push(encodePointer(path.reverse()));
    }
  }
  return { count, first };
}
const MISSING = Symbol("missing");

const MARK = { breaking: "✖", risky: "⚠", safe: "·" } as const;
const LONGEST = 300;

export function driftText({ api, url, digest, same, split, result, places }: DriftReport): string {
  const lines = [`${api} and ${url}`, `  ${digest}`];
  if (!same || split) lines.push("");
  for (const cls of ["breaking", "risky", "safe"] as const) for (const c of result.changes) if (c.class === cls) lines.push(`  ${MARK[cls]} ${cls.padEnd(8)} ${c.message}  ${c.kind}`);
  if (places.count > 0) {
    if (result.changes.length > 0) lines.push("");
    lines.push(`  ${places.count} place${places.count === 1 ? "" : "s"} with another value${places.count > places.first.length ? `, of which the first ${places.first.length} are` : ""}:`);
    for (const p of places.first) lines.push(`    ${p === "" ? "the whole description" : p.length > LONGEST ? `${p.slice(0, LONGEST)}…` : p}`);
  }
  if (split) {
    if (!same) lines.push("");
    lines.push("  The reviewed description has several files, so paths and components are only compared by what they mean for clients: not their examples or servers");
  }
  lines.push("", same ? "✔ What is published is what was reviewed" : "✖ What is published isn't what was reviewed");
  return `${lines.map((l) => visible(l)).join("\n")}\n`;
}
