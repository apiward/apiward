/** `apiward names`: names that mean one thing in an API and something else in another. */
import { visible, type ApiSpec, type FormatPack, type Host, type NamedValue } from "@apiward/engine";
import { pickPack } from "./diff.ts";

export interface Variant {
  /** Such as "string (uuid)" or "integer or string"; for spellings, the name. */
  readonly is: string;
  readonly apis: readonly { readonly api: string; readonly count: number; readonly uri: string; readonly pointer: string }[];
}

export interface Difference {
  readonly name: string;
  /** `type`: the types contradict each other. `spelling`: the same name is written in another way. */
  readonly kind: "type" | "spelling";
  /** What most APIs have comes first. */
  readonly variants: readonly Variant[];
  /** Why the config allows it. */
  readonly reason?: string;
}

export interface NamesReport {
  readonly apis: readonly { readonly api: string; readonly names?: number; readonly note?: string; readonly failed?: true }[];
  /** Names that more than one API has. */
  readonly shared: number;
  readonly differences: readonly Difference[];
  /** Of `mayDiffer`: names that don't differ (any more). */
  readonly unused: readonly string[];
}

/** Types together, of one name. With more of them, it differs anyway. */
const MOST_GROUPS = 1000;
const NOT_READ = "not an API description that Apiward can read; apiward check says more";

/** `customer_id` and `customerId` are the same name, but `p99_9` isn't `p999`. */
const plainly = (name: string) => name.replace(/(?<!\d)[_\-. ]|[_\-. ](?!\d)/g, "").toLowerCase() || name;

/** Formats of texts that exclude each other. Others can overlap, such as `uri` and `url`, or are known only to the team. */
const EXCLUSIVE: ReadonlySet<string> = new Set(["date", "date-time", "time", "duration", "uuid", "ipv4", "ipv6", "email", "uri"].map((format) => `string (${format})`));
/** Without a format that can't contradict another one. */
const plainType = (type: string) => (type.startsWith("string (") && !EXCLUSIVE.has(type) ? "string" : type);
const plainTypes = ({ types = [] }: Use) => [...new Set(types.map(plainType))].sort();
/** Whether a value can be right for both. Without a format, a text can have any. */
const fits = (a: readonly string[], b: readonly string[]) => a.some((x) => b.some((y) => x === y || (/^(?:integer|number)$/.test(x) && /^(?:integer|number)$/.test(y)) || (x === "string" && y.startsWith("string")) || (y === "string" && x.startsWith("string"))));

/** `family`: the first version of the API. */
type Use = NamedValue & { readonly api: string; readonly family: string };

function variantsOf(uses: readonly Use[], is: (use: Use) => string): Variant[] {
  const found = new Map<string, Map<string, { api: string; count: number; use: Use }>>();
  for (const use of uses) {
    const apis = found.get(is(use)) ?? new Map<string, { api: string; count: number; use: Use }>();
    if (!found.has(is(use))) found.set(is(use), apis);
    const known = apis.get(use.api);
    if (known !== undefined) known.count += use.count;
    else apis.set(use.api, { api: use.api, count: use.count, use });
  }
  const all = [...found].sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1));
  return all.map(([text, apis]) => ({ is: text, apis: [...apis.values()].map(({ api, count, use }) => ({ api, count, ...use.place() })) }));
}

/** Whether the types in two APIs contradict each other. What one API does by itself is its own matter. */
function contradicts(uses: readonly Use[]): boolean {
  const groups = new Map<string, { readonly types: readonly string[]; readonly families: Set<string> }>();
  for (const use of uses) {
    const types = plainTypes(use);
    const group = groups.get(types.join(" "));
    if (group !== undefined) group.families.add(use.family);
    else if (groups.size === MOST_GROUPS) return true;
    else groups.set(types.join(" "), { types, families: new Set([use.family]) });
  }
  const all = [...groups.values()];
  return all.some((a, i) => all.slice(i + 1).some((b) => !fits(a.types, b.types) && new Set([...a.families, ...b.families]).size > 1));
}

export function compareNames(all: readonly { readonly api: string; readonly family?: string; readonly names: readonly NamedValue[] }[], mayDiffer: Readonly<Record<string, string>> = {}): Pick<NamesReport, "shared" | "differences" | "unused"> {
  const byName = new Map<string, Use[]>();
  for (const { api, family = api, names } of all) for (const value of names) {
    const key = plainly(value.name);
    const uses = byName.get(key);
    if (uses === undefined) byName.set(key, [{ ...value, api, family }]);
    else uses.push({ ...value, api, family });
  }
  const reasons = new Map(Object.entries(mayDiffer).map(([name, reason]) => [plainly(name), reason]));
  const used = new Set<string>();
  let shared = 0;
  const differences: Difference[] = [];
  for (const [key, uses] of byName) {
    if (uses.every((u) => u.family === uses[0]?.family)) continue;
    shared++;
    const reason = reasons.get(key);
    const found = (kind: Difference["kind"], variants: readonly Variant[]) => {
      if (reason !== undefined) used.add(key);
      differences.push({ name: (kind === "spelling" ? variants[0]?.is : mostly(uses)) ?? key, kind, variants, ...(reason !== undefined ? { reason } : {}) });
    };
    const typed = uses.filter((u) => u.types !== undefined);
    if (contradicts(typed)) found("type", variantsOf(typed, (u) => plainTypes(u).join(" or ")));
    // A team can write parameters in another way than properties
    for (const where of ["property", "parameter"] as const) {
      const own = uses.filter((u) => u.in === where);
      if (new Set(own.map((u) => u.name)).size > 1 && new Set(own.map((u) => u.family)).size > 1) found("spelling", variantsOf(own, (u) => u.name));
    }
  }
  const isBefore = (a: Difference, b: Difference) => a.name.toLowerCase() < b.name.toLowerCase() || (a.name.toLowerCase() === b.name.toLowerCase() && a.kind > b.kind);
  return { shared, differences: differences.sort((a, b) => (isBefore(a, b) ? -1 : 1)), unused: Object.keys(mayDiffer).filter((name) => !used.has(plainly(name))) };
}

/** The name as most APIs write it. */
function mostly(uses: readonly Use[]): string | undefined {
  const apis = new Map<string, Set<string>>();
  for (const { name, api } of uses) apis.set(name, (apis.get(name) ?? new Set()).add(api));
  return [...apis].reduce<[string, Set<string>] | undefined>((a, b) => (a !== undefined && a[1].size >= b[1].size ? a : b), undefined)?.[0];
}

type Named = Pick<ApiSpec, "id" | "entry" | "format"> & { readonly supersedes?: string };

/** The first version of each API: a new one can differ from the one that it replaces. */
function familiesOf(apis: readonly Named[]): (id: string) => string {
  const before = new Map(apis.map((a) => [a.id, a.supersedes]));
  return (id) => {
    const passed = new Set([id]);
    let first = id;
    for (let next = before.get(id); next !== undefined && !passed.has(next); next = before.get(next)) passed.add((first = next));
    return first;
  };
}

export async function readNames(apis: readonly Named[], packs: readonly FormatPack[], host: Host, mayDiffer?: Readonly<Record<string, string>>): Promise<NamesReport> {
  const about: NamesReport["apis"][number][] = [];
  const all: { api: string; family: string; names: readonly NamedValue[] }[] = [];
  const familyOf = familiesOf(apis);
  for (const { id: api, entry, format } of apis) {
    if (entry === undefined) {
      about.push({ api, note: "only the names of OpenAPI descriptions are compared so far" });
      continue;
    }
    try {
      await host.readText(entry);
    } catch (err) {
      about.push({ api, note: (err as Error).message, failed: true });
      continue;
    }
    const pack = await pickPack(packs, host, format, entry);
    if (pack !== undefined && pack.names === undefined) {
      about.push({ api, note: "only the names of OpenAPI descriptions are compared so far" });
      continue;
    }
    const graph = await pack?.assemble(entry, host);
    const version = graph && pack?.version(graph);
    const found = graph === undefined || version === undefined || pack?.supports(version) !== true ? undefined : pack.names?.(graph, version);
    if (found === undefined) {
      about.push({ api, note: NOT_READ, failed: true });
      continue;
    }
    const wrong = graph?.diagnostics.find((d) => (d.severity ?? "error") === "error")?.message;
    const lost = wrong ?? (found.lost === undefined ? undefined : `${JSON.stringify(found.lost.slice(0, 200))} leads nowhere`);
    about.push({ api, names: new Set(found.names.map((n) => n.name)).size, ...(lost !== undefined ? { note: `only a part of it could be read: ${lost}`, failed: true as const } : found.remote !== undefined ? { note: `${found.remote} reference${found.remote === 1 ? "" : "s"} to other servers not compared, as Apiward doesn't fetch them` } : {}) });
    all.push({ api, family: familyOf(api), names: found.names });
  }
  const compared = compareNames(all, mayDiffer);
  // Without all APIs, nobody can tell whether a name still differs
  return { apis: about, ...compared, ...(about.some((a) => a.failed) ? { unused: [] } : {}) };
}

/** APIs that are named for a variant. */
const MOST_SHOWN = 5;

export function namesText({ apis, shared, differences, unused }: NamesReport, pathOf: (uri: string) => string): string {
  const lines: string[] = [];
  for (const { name, kind, variants } of differences.filter((d) => d.reason === undefined)) {
    lines.push(`✖ ${name}: ${kind === "type" ? "another type in another API" : "written in different ways"}`);
    for (const { is, apis: found } of variants) {
      const first = found[0];
      lines.push(`    ${is}: ${found.slice(0, MOST_SHOWN).map((a) => a.api).join(", ")}${found.length > MOST_SHOWN ? ` and ${found.length - MOST_SHOWN} more` : ""}`, ...(first === undefined ? [] : [`      ${pathOf(first.uri)}#${first.pointer}`]));
    }
    lines.push("");
  }
  const allowed = differences.filter((d) => d.reason !== undefined);
  for (const { name, reason } of allowed) lines.push(`· ${name} may differ: ${reason}`);
  if (allowed.length > 0) lines.push("");
  for (const { api, note, failed } of apis) if (note !== undefined) lines.push(`${failed === true ? "✖ " : ""}${api}: ${note}`);
  for (const name of unused) lines.push(`${name} doesn't differ, so names.mayDiffer doesn't need it`);
  const read = apis.filter((a) => a.names !== undefined).length;
  const wrong = differences.length - allowed.length;
  lines.push(read < 2 ? "Nothing to compare: it takes at least two APIs" : `${read} APIs share ${shared} name${shared === 1 ? "" : "s"}: ${wrong === 0 ? "no differences" : `${wrong} difference${wrong === 1 ? "" : "s"}`}${allowed.length > 0 ? `, and ${allowed.length} allowed` : ""}`);
  return `${lines.map((l) => visible(l)).join("\n")}\n`;
}
