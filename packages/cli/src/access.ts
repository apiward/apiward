/** `apiward access`: which credentials each operation asks for, and what changed since an earlier version. */
import { createHash } from "node:crypto";
import { byText, visible, type AccessKind, type AccessOperation, type AccessRequirement, type ApiAccess, type ApiConfig, type ApiGraph, type ApiSpec, type FormatPack, type Host, type ProjectConfig } from "@apiward/engine";
import { apisAtBase, findPrevious, goneApis, loadAtBase, pickPack, type GitRevisionHost } from "./diff.ts";

export interface AccessChange {
  readonly operation: string;
  /** `opened`: credentials were needed, and aren't any more. `closed`: the other way round. */
  readonly kind: "opened" | "closed" | "changed" | "added" | "removed";
  /** For people, so a long one is cut. */
  readonly before?: string;
  readonly after?: string;
}

export interface AccessReport extends Partial<ApiAccess> {
  readonly api: string;
  readonly note?: string;
  readonly failed?: true;
  /** The API that this one supersedes, if it is compared with that. */
  readonly against?: string;
  /** With an earlier version. */
  readonly changes?: readonly AccessChange[];
}

type Source = Pick<ApiSpec, "entry" | "format">;
type Unread = { readonly note: string; readonly failed?: true };

async function read({ entry, format }: Source, packs: readonly FormatPack[], host: Host, load: (pack: FormatPack, entry: string) => Promise<{ readonly graph: ApiGraph; readonly lost?: string }>): Promise<ApiAccess | Unread> {
  if (entry === undefined) return { note: "only OpenAPI descriptions say which credentials an operation needs" };
  try {
    await host.readText(entry);
  } catch (err) {
    return { note: (err as Error).message, failed: true };
  }
  const pack = await pickPack(packs, host, format, entry);
  if (pack !== undefined && pack.access === undefined) return { note: "only OpenAPI descriptions say which credentials an operation needs" };
  const { graph, lost } = pack === undefined ? {} : await load(pack, entry);
  if (lost !== undefined) return { note: `${lost}, so nobody can say what it had`, failed: true };
  const version = graph && pack?.version(graph);
  if (pack?.access === undefined || graph === undefined || version === undefined || !pack.supports(version)) return { note: "not an OpenAPI description that Apiward can read; apiward check says more", failed: true };
  return pack.access(graph, version);
}

export async function readAccess(apis: readonly (Source & Pick<ApiSpec, "id">)[], packs: readonly FormatPack[], host: Host, since?: { readonly config: ProjectConfig; readonly base: GitRevisionHost; readonly withGone: boolean }): Promise<AccessReport[]> {
  const out: AccessReport[] = [];
  const now = (api: Source) => read(api, packs, host, async (pack, entry) => ({ graph: await pack.assemble(entry, host) }));
  if (since === undefined) {
    for (const api of apis) out.push({ api: api.id, ...(await now(api)) });
    return out;
  }
  const { config, base, withGone } = since;
  const old = await apisAtBase(config, base);
  for (const { id } of apis) {
    const api = config.apis.find((a) => a.id === id) as ApiConfig;
    const found = await now(api);
    if ("note" in found) {
      out.push({ api: id, ...found });
      continue;
    }
    const previous = await findPrevious(config, old, api, base);
    if (previous === undefined) {
      const isIgnored = api.entry !== undefined && old.some((a) => a.id === id) && base.ignoresAny([api.entry]);
      out.push({ api: id, ...found, ...(isIgnored ? { note: `git ignores its files, so ${base.rev} has no version to compare with`, failed: true } : { note: `new API (not in ${base.rev})` }) });
      continue;
    }
    const before = await read(previous.source, packs, base, (pack, entry) => loadAtBase(pack, base, host, config.root, entry, undefined));
    if ("note" in before) out.push({ api: id, ...found, note: `can't be compared with ${base.rev}: ${before.note}`, failed: true });
    else out.push({ api: id, ...found, ...(previous.lineage === "successor" ? { against: previous.source.id } : {}), problems: [...found.problems, ...before.problems.map((p) => `at ${base.rev}: ${p}`)], changes: compareAccess(before, found) });
  }
  if (withGone) for (const { id } of goneApis(config, old)) out.push({ api: id, note: `was in ${base.rev}, and isn't in the config any more` });
  return out;
}

const nameOf = (o: AccessOperation) => `${o.method} ${o.path}`;
/** Parameters can get other names. */
const looseName = (o: AccessOperation) => `${o.method} ${o.path.replace(/\{[^{}]*\}/g, "{}")}`;
const isOpen = (kind: AccessKind) => kind !== "protected";

/** Each operation with what it was: the same path first, then the same but for the names of its parameters. */
function pairs(before: readonly AccessOperation[], after: readonly AccessOperation[]) {
  const left = new Set(before);
  const was = new Map<AccessOperation, AccessOperation>();
  for (const name of [nameOf, looseName]) {
    const byName = new Map<string, AccessOperation[]>();
    for (const o of left) {
      const same = byName.get(name(o));
      if (same === undefined) byName.set(name(o), [o]);
      else same.push(o);
    }
    for (const list of byName.values()) list.reverse();
    for (const o of after) {
      const old = was.has(o) ? undefined : byName.get(name(o))?.pop();
      if (old === undefined) continue;
      was.set(o, old);
      left.delete(old);
    }
  }
  return { was, gone: left };
}

/** Short, as thousands of requirements can name a scheme with long addresses. */
const digest = (parts: readonly string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("base64");

/** Header names don't depend on case. Those of query parameters and cookies do. */
const sameHeader = (about: string) => (about.startsWith("API key in header ") ? about.toLowerCase() : about);

/** What is needed, whatever the names of the schemes and the order are. */
function meanings({ requirements, schemes }: ApiAccess): string[] {
  const ids = new Map(Object.entries(schemes).map(([name, scheme]) => [name, digest(scheme === null ? ["", name] : [sameHeader(scheme.about), ...scheme.addresses])]));
  return requirements.map(({ access, ways }) => JSON.stringify([access, [...new Set(ways.map((way) => JSON.stringify(way.map(({ scheme, scopes }) => [ids.get(scheme), ...[...new Set(scopes)].sort(byText)].join("\n")).sort(byText))))].sort(byText)]));
}

export function compareAccess(before: ApiAccess, after: ApiAccess): AccessChange[] {
  const { was, gone } = pairs(before.operations, after.operations);
  const [oldMeaning, newMeaning] = [meanings(before), meanings(after)];
  const [oldText, newText] = [texts(before).map(cut), texts(after).map(cut)];
  const out: AccessChange[] = [];
  const oldDetails = detailsOf(before);
  const newDetails = detailsOf(after);
  /** By the two requirements, because thousands of operations can have both. */
  const compared = new Map<string, Omit<AccessChange, "operation"> | undefined>();
  const change = (a: number, b: number): Omit<AccessChange, "operation"> | undefined => {
    if (oldMeaning[a] === newMeaning[b]) return undefined;
    const [then, now] = [before.requirements[a] as AccessRequirement, after.requirements[b] as AccessRequirement];
    const kind = isOpen(then.access) === isOpen(now.access) ? "changed" : isOpen(now.access) ? "opened" : "closed";
    if (oldText[a] !== newText[b]) return { kind, before: oldText[a] as string, after: newText[b] as string };
    // Cut, or with other addresses: only what differs is worth showing
    const [from, to] = [oldDetails(a), newDetails(b)];
    const only = (list: ReadonlySet<string>, other: ReadonlySet<string>) => cut([...list].filter((x) => !other.has(x)).join(", "));
    return { kind, before: `${oldText[a]} [${only(from, to)}]`, after: `${newText[b]} [${only(to, from)}]` };
  };
  for (const o of after.operations) {
    const old = was.get(o);
    if (old === undefined) {
      out.push({ operation: nameOf(o), kind: "added", after: newText[o.requirement] as string });
      continue;
    }
    const key = `${old.requirement} ${o.requirement}`;
    if (!compared.has(key)) compared.set(key, change(old.requirement, o.requirement));
    const found = compared.get(key);
    if (found !== undefined) out.push({ operation: nameOf(o), ...found });
  }
  for (const o of gone) out.push({ operation: nameOf(o), kind: "removed", before: oldText[o.requirement] as string });
  return out;
}

/** Schemes, scopes and addresses of a requirement, one by one. */
function detailsOf({ requirements, schemes }: ApiAccess): (requirement: number) => ReadonlySet<string> {
  const known = new Map<number, ReadonlySet<string>>();
  const addresses = new Map(Object.entries(schemes).map(([name, scheme]) => [name, (scheme?.addresses ?? []).map(cut)]));
  return (at) => {
    const before = known.get(at);
    if (before !== undefined) return before;
    const needs = (requirements[at] as AccessRequirement).ways.flat();
    const found = new Set(needs.flatMap(({ scheme, scopes }) => [scheme, ...scopes.map((s) => `${scheme}: ${s}`)]));
    for (const name of new Set(needs.map((n) => n.scheme))) for (const address of addresses.get(name) ?? []) found.add(address);
    known.set(at, found);
    return found;
  };
}

const OPEN: Readonly<Record<Exclude<AccessKind, "protected">, string>> = { public: "public", unsaid: "no word about security", optional: "public, or with" };
const LONGEST = 500;
const cut = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text);

/** One for each requirement, with the same text for the same names in another order. */
function texts({ requirements, schemes }: ApiAccess): string[] {
  const names = new Map(Object.entries(schemes).map(([name, scheme]) => [name, cut(`${name} (${scheme?.about ?? "not described"})`)]));
  return requirements.map(({ access, ways }) => {
    const either = ways.map((way) => way.map(({ scheme, scopes }) => `${names.get(scheme)}${scopes.length === 0 ? "" : `: ${[...scopes].sort(byText).join(", ")}`}`).sort(byText).join(" and ")).sort(byText).join(", or ");
    return access === "protected" ? either : access === "optional" ? `${OPEN.optional} ${either}` : OPEN[access];
  });
}

const ORDER: readonly AccessKind[] = ["unsaid", "public", "optional", "protected"];
const MARK = { opened: "⚠", closed: "·", changed: "·", added: "+", removed: "-" } as const;
/** What needs a look comes first. */
const KINDS: readonly AccessChange["kind"][] = ["opened", "changed", "closed", "added", "removed"];

export function accessText(reports: readonly AccessReport[], base?: string): string {
  const blocks = reports.map(({ api, note, failed, operations, requirements = [], schemes = {}, problems = [], against, changes }) => {
    if (operations === undefined) return visible(`${failed === true ? "✖ " : ""}${api}: ${note}`);
    const count = (kind: AccessKind) => operations.filter((o) => o.access === kind).length;
    const open = [[count("public"), "public"], [count("optional"), "with optional credentials"], [count("unsaid"), "without a word about security"]] as const;
    const lines = [`${api}: ${operations.length} operation${operations.length === 1 ? "" : "s"}${open.filter(([n]) => n > 0).map(([n, what]) => `, ${n} ${what}`).join("")}`];
    const about = texts({ operations, requirements, schemes, problems });
    const groups = new Map<string, { kind: AccessKind; names: string[] }>();
    for (const o of operations) {
      const text = about[o.requirement] as string;
      const group = groups.get(text) ?? { kind: o.access, names: [] };
      groups.set(text, group);
      group.names.push(nameOf(o));
    }
    for (const kind of ORDER) for (const [text, group] of groups) if (group.kind === kind) lines.push("", `  ${text}`, ...group.names.map((name) => `    ${name}`));
    for (const problem of problems) lines.push("", `  ⚠ ${problem}`);
    if (note !== undefined) lines.push("", `  ${failed === true ? "✖ " : ""}${note}`);
    if (changes !== undefined) {
      const since = against === undefined ? base : `${against} at ${base}`;
      lines.push("", changes.length === 0 ? `  Nothing changed since ${since}` : `  Changed since ${since}:`);
      for (const kind of KINDS) for (const c of changes) if (c.kind === kind) lines.push(`    ${MARK[kind]} ${c.operation}: ${c.before === undefined ? `new, ${c.after}` : c.after === undefined ? `gone, was ${c.before}` : `${c.before} → ${c.after}`}`);
    }
    return lines.map((l) => visible(l)).join("\n");
  });
  return `${blocks.join("\n\n")}\n`;
}
