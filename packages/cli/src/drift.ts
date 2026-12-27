/** `apiward drift`: whether the description that a portal or an API publishes is the one that was reviewed. */
import { createHash } from "node:crypto";
import { at as nodeAt, decodePointer, diffApis, encodePointer, get, HostError, visible, type ApiGraph, type DiffResult, type Document, type FormatPack, type Host, type Node } from "@apiward/engine";
import { pickPack } from "./diff.ts";
import { differentPlaces, PlacesProblem, type Places } from "./drift-places.ts";

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
const MOST_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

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
  /** Nothing differs, or only how it is written, such as YAML instead of JSON, or one file instead of several. */
  readonly same: boolean;
  /** From the reviewed description to the published one. */
  readonly result: DiffResult;
  /** All places with another content, also those that say nothing about compatibility, such as examples. */
  readonly places: Places;
  /** What was asked to be left out: it counts neither for `places` nor for `result`. */
  readonly ignored: readonly Ignored[];
}

export interface Ignored {
  /** A JSON pointer. */
  readonly pointer: string;
  /** Missing if neither description has it. */
  readonly differs?: boolean;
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

export async function compareWithPublished(reviewed: { readonly id: string; readonly entry: string; readonly format?: string | undefined }, published: Published, packs: readonly FormatPack[], host: Host, options: { readonly today: string; readonly root: string; readonly ignore?: readonly string[] }): Promise<DriftReport> {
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
  if (text !== published.text && (await pickPack([pack], there, reviewed.format, home)) === undefined) throw nothing;
  let [before, after] = [await pack.assemble(reviewed.entry, host), await pack.assemble(home, there)];
  if (after.entry !== undefined && isEmpty(after.entry.root)) throw nothing;
  const follow = before.documents.size > 1;
  const ignored = leftOut(before, after, options.ignore ?? [], follow);
  if (ignored.length > 0) {
    // Before anything is compared, so that nothing that follows from these places counts either
    const prepare = (doc: Document) => ({ ...doc, root: without(doc.root, ignored.map((i) => pathOf(i.pointer))) });
    const rest = [await pack.assemble(reviewed.entry, host, prepare), await pack.assemble(home, there, prepare)] as const;
    for (const [i, whole] of [before, after].entries()) {
      const needed = neededBy(whole, rest[i] as ApiGraph, ignored);
      if (needed !== undefined) throw new DriftProblem(`--ignore can't leave out ${needed.pointer}, because "${needed.ref}" refers to it from another place`);
    }
    [before, after] = rest;
  }
  for (const [graph, entry, name] of [[before, reviewed.entry, reviewed.id], [after, home, published.url]] as const) {
    // A repeated key too: some tools take the first value, others the last. The same text has the same mistakes
    const wrong = graph.diagnostics.find((d) => (d.severity ?? "error") === "error" && !(d.uri === entry && graph.documents.has(entry) && text === published.text));
    if (wrong !== undefined) throw new DriftProblem(`${name} can't be read completely, so it can't be compared: ${wrong.message}`);
  }
  let places: Places;
  try {
    places = differentPlaces(before, after, follow);
  } catch (err) {
    if (err instanceof PlacesProblem) throw new DriftProblem(`${reviewed.id} can't be compared with ${published.url}: ${err.message}`);
    throw err;
  }
  // With the same content there is nothing to compare, also if a reference leads nowhere in both
  const compared = diffApis(before, places.count === 0 ? before : after, pack, { lineage: "same-version", today: options.today, root: options.root, descriptions: true });
  if (compared.toolErrors.length > 0) throw new DriftProblem(`${reviewed.id} can't be compared with ${published.url}, where "base" is the reviewed description and "new" the published one: ${compared.toolErrors.join("; ")}`);
  const result = { ...compared, changes: compared.changes.map((c) => (c.after?.uri === home ? { ...c, after: { ...c.after, uri: published.url } } : c)) };
  return { api: reviewed.id, url: published.url, digest: published.digest, same: places.count === 0, result, places, ignored };
}

const pathOf = (pointer: string): string[] => decodePointer(pointer) ?? [];

/** What other parts refer to, by a reference or a name, and what says how to read the rest. Without it, the others would mean something else. */
const NEEDED = new Set(["openapi", "swagger", "$self", "jsonSchemaDialect", "components", "definitions", "parameters", "responses", "securityDefinitions"]);

function leftOut(before: ApiGraph, after: ApiGraph, pointers: readonly string[], follow: boolean): Ignored[] {
  const [a, b] = [before.entry, after.entry];
  if (a === undefined || b === undefined || pointers.length === 0) return [];
  if (before.roots !== undefined) throw new DriftProblem("--ignore is only for OpenAPI descriptions");
  return [...new Set(pointers)].map((pointer) => {
    const path = pathOf(pointer);
    if (NEEDED.has(path[0] as string)) throw new DriftProblem(`--ignore can't leave out ${pointer}: other parts depend on /${path[0]}`);
    for (const { root } of [a, b]) {
      for (let i = 0; i < path.length; i++) {
        const above = nodeAt(root, path.slice(0, i));
        const why = above?.kind === "array" ? "is a list" : get(above, "$ref") !== undefined ? "has a $ref" : get(above, "<<") !== undefined ? "takes fields from another place with <<" : undefined;
        if (why !== undefined) throw new DriftProblem(`--ignore can't leave out ${pointer}, because ${encodePointer(path.slice(0, i))} ${why}; leave that out as a whole`);
      }
    }
    const [x, y] = [nodeAt(a.root, path), nodeAt(b.root, path)];
    if (x === undefined && y === undefined) return { pointer };
    if (x === undefined || y === undefined) return { pointer, differs: true };
    try {
      return { pointer, differs: differentPlaces({ ...before, entry: { ...a, root: x } }, { ...after, entry: { ...b, root: y } }, follow).count > 0 };
    } catch (err) {
      if (err instanceof PlacesProblem) return { pointer, differs: true };
      throw err;
    }
  });
}

/** A reference in the rest of a description to what was left out of it, or to something around that. */
function neededBy(whole: ApiGraph, rest: ApiGraph, ignored: readonly Ignored[]): { readonly pointer: string; readonly ref: string } | undefined {
  const paths = ignored.map(({ pointer }) => ({ pointer, path: pathOf(pointer) }));
  for (const { uri, root } of rest.documents.values()) {
    const from = whole.documents.get(uri);
    const left: Node[] = [root];
    for (let node = left.pop(); node !== undefined; node = left.pop()) {
      if (node.kind === "object") for (const e of node.entries) left.push(e.value);
      else if (node.kind === "array") for (const item of node.items) left.push(item);
      else if (from !== undefined && typeof node.value === "string" && /^[^\s#]*#[^\s]/.test(node.value)) {
        const target = whole.resolve(from, node.value, node);
        if (target === undefined || target.doc !== whole.entry || target.pointer.length === 0) continue;
        const found = paths.find(({ path }) => path.every((key, i) => i >= target.pointer.length || String(target.pointer[i]) === key));
        if (found !== undefined) return { pointer: found.pointer, ref: node.value };
      }
    }
  }
  return undefined;
}

/** Without what is at these paths, none of which leads through a list. */
function without(node: Node, paths: readonly (readonly string[])[]): Node {
  if (node.kind !== "object" || paths.length === 0) return node;
  const gone = new Set(paths.filter((p) => p.length === 1).map((p) => p[0]));
  const inside = (key: string) => paths.filter((p) => p.length > 1 && p[0] === key).map((p) => p.slice(1));
  return { ...node, entries: node.entries.flatMap((e) => (gone.has(e.key) ? [] : [{ ...e, value: without(e.value, inside(e.key)) }])) };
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

/** GraphQL takes an answer in JSON for a query, which it skips: a schema without types is left. */
const isEmpty = (root: Node) => root.kind === "object" && root.entries.every(({ value }) => value.kind === "object" && value.entries.length === 0);

const MARK = { breaking: "✖", risky: "⚠", safe: "·" } as const;
const LONGEST = 300;

export function driftText({ api, url, digest, same, result, places, ignored }: DriftReport): string {
  const lines = [`${api} and ${url}`, `  ${digest}`];
  if (!same) lines.push("");
  for (const cls of ["breaking", "risky", "safe"] as const) for (const c of result.changes) if (c.class === cls) lines.push(`  ${MARK[cls]} ${cls.padEnd(8)} ${c.message}  ${c.kind}`);
  if (places.count > 0) {
    if (result.changes.length > 0) lines.push("");
    lines.push(`  ${places.count} place${places.count === 1 ? "" : "s"} with another value${places.count > places.first.length ? `, of which the first ${places.first.length} are` : ""}:`);
    for (const p of places.first) lines.push(`    ${p === "" ? "the whole description" : p.length > LONGEST ? `${p.slice(0, LONGEST)}…` : p}`);
  }
  if (ignored.length > 0) lines.push("", "  Left out:", ...ignored.map(({ pointer, differs }) => `    ${pointer}  ${differs === undefined ? "(in neither of them)" : differs ? "(differs)" : "(the same)"}`));
  lines.push("", same ? "✔ What is published is what was reviewed" : "✖ What is published isn't what was reviewed");
  return `${lines.map((l) => visible(l)).join("\n")}\n`;
}
