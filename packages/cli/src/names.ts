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

/** Of one name. A description can have a new format each time. */
const MOST_VARIANTS = 50;
const NOT_READ = "not an API description that Apiward can read; apiward check says more";

/** `customer_id` and `customerId` are the same name. */
const plainly = (name: string) => name.replace(/[_\-. ]/g, "").toLowerCase() || name;

/** Whether a value can be right for both. Without a format, a text can have any. */
function fits(a: readonly string[] = [], b: readonly string[] = []): boolean {
  const base = (type: string) => (type.startsWith("string (") ? "string" : type === "integer" ? "number" : type);
  return a.some((x) => b.some((y) => x === y || (base(x) === base(y) && !(x.startsWith("string (") && y.startsWith("string (")))));
}

type Use = NamedValue & { readonly api: string };

function variantsOf(uses: readonly Use[], is: (use: Use) => string): Variant[] {
  const found = new Map<string, Map<string, { api: string; count: number; uri: string; pointer: string }>>();
  for (const use of uses) {
    const apis = found.get(is(use)) ?? new Map<string, { api: string; count: number; uri: string; pointer: string }>();
    if (!found.has(is(use))) found.set(is(use), apis);
    const known = apis.get(use.api);
    if (known !== undefined) known.count += use.count;
    else apis.set(use.api, { api: use.api, count: use.count, uri: use.uri, pointer: use.pointer });
  }
  return [...found].map(([text, apis]) => ({ is: text, apis: [...apis.values()] })).sort((a, b) => b.apis.length - a.apis.length || (a.is < b.is ? -1 : 1));
}

/** Whether two APIs differ. What one API does by itself is its own matter. */
function differs(uses: readonly Use[], key: (use: Use) => string, isSame: (a: Use, b: Use) => boolean): boolean {
  const groups = new Map<string, { readonly use: Use; readonly apis: Set<string> }>();
  for (const use of uses) {
    const group = groups.get(key(use));
    if (group !== undefined) group.apis.add(use.api);
    else if (groups.size < MOST_VARIANTS) groups.set(key(use), { use, apis: new Set([use.api]) });
  }
  const all = [...groups.values()];
  return all.some((a, i) => all.slice(i + 1).some((b) => new Set([...a.apis, ...b.apis]).size > 1 && !isSame(a.use, b.use)));
}

export function compareNames(all: readonly { readonly api: string; readonly names: readonly NamedValue[] }[], mayDiffer: Readonly<Record<string, string>> = {}): Pick<NamesReport, "shared" | "differences" | "unused"> {
  const byName = new Map<string, Use[]>();
  for (const { api, names } of all) for (const value of names) {
    const key = plainly(value.name);
    const uses = byName.get(key);
    if (uses === undefined) byName.set(key, [{ ...value, api }]);
    else uses.push({ ...value, api });
  }
  const reasons = new Map(Object.entries(mayDiffer).map(([name, reason]) => [plainly(name), reason]));
  const used = new Set<string>();
  let shared = 0;
  const differences: Difference[] = [];
  for (const [key, uses] of byName) {
    if (uses.every((u) => u.api === uses[0]?.api)) continue;
    shared++;
    const reason = reasons.get(key);
    const found = (kind: Difference["kind"], variants: readonly Variant[]) => {
      if (reason !== undefined) used.add(key);
      differences.push({ name: (kind === "spelling" ? variants[0]?.is : variantsOf(uses, (u) => u.name)[0]?.is) ?? key, kind, variants, ...(reason !== undefined ? { reason } : {}) });
    };
    const typed = uses.filter((u) => u.types !== undefined);
    const typeOf = (u: Use) => (u.types ?? []).join(" or ");
    if (differs(typed, typeOf, (a, b) => fits(a.types, b.types))) found("type", variantsOf(typed, typeOf).slice(0, MOST_VARIANTS));
    // A team can write parameters in another way than properties
    for (const where of ["property", "parameter"] as const) {
      const own = uses.filter((u) => u.in === where);
      if (differs(own, (u) => u.name, (a, b) => a.name === b.name)) found("spelling", variantsOf(own, (u) => u.name).slice(0, MOST_VARIANTS));
    }
  }
  const isBefore = (a: Difference, b: Difference) => a.name.toLowerCase() < b.name.toLowerCase() || (a.name.toLowerCase() === b.name.toLowerCase() && a.kind > b.kind);
  return { shared, differences: differences.sort((a, b) => (isBefore(a, b) ? -1 : 1)), unused: Object.keys(mayDiffer).filter((name) => !used.has(plainly(name))) };
}

export async function readNames(apis: readonly Pick<ApiSpec, "id" | "entry" | "format">[], packs: readonly FormatPack[], host: Host, mayDiffer?: Readonly<Record<string, string>>): Promise<NamesReport> {
  const about: NamesReport["apis"][number][] = [];
  const all: { api: string; names: readonly NamedValue[] }[] = [];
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
    about.push({ api, names: new Set(found.names.map((n) => n.name)).size });
    all.push({ api, names: found.names });
  }
  return { apis: about, ...compareNames(all, mayDiffer) };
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
