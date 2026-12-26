/** `apiward access`: which credentials each operation asks for, and what changed since an earlier version. */
import { visible, type AccessKind, type AccessOperation, type AccessWay, type ApiAccess, type ApiConfig, type ApiSpec, type FormatPack, type Host, type ProjectConfig } from "@apiward/engine";
import { apisAtBase, findPrevious, pickPack, type GitRevisionHost } from "./diff.ts";

export interface AccessChange {
  readonly operation: string;
  /** `opened`: credentials were needed, and aren't any more. `closed`: the other way round. */
  readonly kind: "opened" | "closed" | "changed" | "added" | "removed";
  readonly before?: string;
  readonly after?: string;
}

export interface AccessReport extends Partial<ApiAccess> {
  readonly api: string;
  readonly note?: string;
  readonly failed?: true;
  /** With an earlier version. */
  readonly changes?: readonly AccessChange[];
}

type Source = Pick<ApiSpec, "id" | "entry" | "format">;

async function read({ entry, format }: Pick<Source, "entry" | "format">, packs: readonly FormatPack[], host: Host): Promise<ApiAccess | { readonly note: string; readonly failed?: true }> {
  if (entry === undefined) return { note: "only OpenAPI descriptions say which credentials an operation needs" };
  try {
    await host.readText(entry);
  } catch (err) {
    return { note: (err as Error).message, failed: true };
  }
  const pack = await pickPack(packs, host, format, entry);
  if (pack !== undefined && pack.access === undefined) return { note: "only OpenAPI descriptions say which credentials an operation needs" };
  const graph = await pack?.assemble(entry, host);
  const version = graph && pack?.version(graph);
  if (pack?.access === undefined || graph === undefined || version === undefined || !pack.supports(version)) return { note: "not an OpenAPI description that Apiward can read; apiward check says more", failed: true };
  return pack.access(graph, version);
}

export async function readAccess(apis: readonly Source[], packs: readonly FormatPack[], host: Host, since?: { readonly config: ProjectConfig; readonly base: GitRevisionHost }): Promise<AccessReport[]> {
  const old = since === undefined ? [] : await apisAtBase(since.config, since.base);
  const out: AccessReport[] = [];
  for (const api of apis) {
    const now = await read(api, packs, host);
    if ("note" in now || since === undefined) {
      out.push({ api: api.id, ...now });
      continue;
    }
    const own = since.config.apis.find((a) => a.id === api.id) as ApiConfig;
    const previous = await findPrevious(since.config, old, own, since.base);
    if (previous === undefined) {
      const isIgnored = own.entry !== undefined && old.some((a) => a.id === own.id) && since.base.ignoresAny([own.entry]);
      out.push({ api: api.id, ...now, ...(isIgnored ? { note: `git ignores its files, so ${since.base.rev} has no version to compare with`, failed: true } : { note: `new API (not in ${since.base.rev})` }) });
      continue;
    }
    const before = await read(previous.source, packs, since.base);
    out.push("note" in before ? { api: api.id, ...now, note: `at ${since.base.rev}: ${before.note}`, failed: true } : { api: api.id, ...now, changes: compareAccess(before, now) });
  }
  return out;
}

/** Parameters can get other names. */
const keyOf = (o: AccessOperation) => `${o.method} ${o.path.replace(/\{[^{}]*\}/g, "{}")}`;
const nameOf = (o: AccessOperation) => `${o.method} ${o.path}`;
const isOpen = (kind: AccessKind) => kind !== "protected";

export function compareAccess(before: ApiAccess, after: ApiAccess): AccessChange[] {
  const old = new Map(before.operations.map((o) => [keyOf(o), o]));
  const out: AccessChange[] = [];
  for (const o of after.operations) {
    const was = old.get(keyOf(o));
    old.delete(keyOf(o));
    const now = describe(o, after.schemes);
    if (was === undefined) {
      out.push({ operation: nameOf(o), kind: "added", after: now });
      continue;
    }
    const then = describe(was, before.schemes);
    if (then === now) continue;
    // Another description of the same scheme is a change too, such as a key that moves into the address
    out.push({ operation: nameOf(o), kind: isOpen(was.access) === isOpen(o.access) ? "changed" : isOpen(o.access) ? "opened" : "closed", before: then, after: now });
  }
  for (const o of old.values()) out.push({ operation: nameOf(o), kind: "removed", before: describe(o, before.schemes) });
  return out;
}

const OPEN: Readonly<Record<Exclude<AccessKind, "protected">, string>> = { public: "public", unsaid: "no word about security", optional: "public, or with" };

const wayText = (way: AccessWay, schemes: ApiAccess["schemes"]) =>
  way.map(({ scheme, scopes }) => `${scheme} (${schemes[scheme] ?? "not described"})${scopes.length === 0 ? "" : `: ${[...scopes].sort().join(", ")}`}`).sort().join(" and ");

/** Thousands of operations can have the same list, from the whole API. */
const described = new WeakMap<readonly AccessWay[], string>();

/** The same text for the same access, whatever the order in the contract is. */
function describe({ access, ways }: Pick<AccessOperation, "access" | "ways">, schemes: ApiAccess["schemes"]): string {
  const known = described.get(ways);
  if (known !== undefined) return known;
  const text = textOf(access, ways, schemes);
  described.set(ways, text);
  return text;
}

function textOf(access: AccessKind, ways: readonly AccessWay[], schemes: ApiAccess["schemes"]): string {
  const either = ways.map((way) => wayText(way, schemes)).sort().join(", or ");
  return access === "protected" ? either : access === "optional" ? `${OPEN.optional} ${either}` : OPEN[access];
}

const ORDER: readonly AccessKind[] = ["unsaid", "public", "optional", "protected"];
const MARK = { opened: "⚠", closed: "·", changed: "·", added: "+", removed: "-" } as const;
/** What needs a look comes first. */
const KINDS: readonly AccessChange["kind"][] = ["opened", "changed", "closed", "added", "removed"];

export function accessText(reports: readonly AccessReport[], base?: string): string {
  const blocks = reports.map(({ api, note, failed, operations, schemes = {}, problems = [], changes }) => {
    const lines: string[] = [];
    if (operations !== undefined) {
      const count = (kind: AccessKind) => operations.filter((o) => o.access === kind).length;
      const open = [[count("public"), "public"], [count("optional"), "with optional credentials"], [count("unsaid"), "without a word about security"]] as const;
      lines.push(`${api}: ${operations.length} operation${operations.length === 1 ? "" : "s"}${open.filter(([n]) => n > 0).map(([n, what]) => `, ${n} ${what}`).join("")}`);
      const groups = new Map<string, { kind: AccessKind; names: string[] }>();
      for (const o of operations) {
        const text = describe(o, schemes);
        const group = groups.get(text) ?? { kind: o.access, names: [] };
        groups.set(text, group);
        group.names.push(nameOf(o));
      }
      for (const kind of ORDER) for (const [text, group] of groups) if (group.kind === kind) lines.push("", `  ${text}`, ...group.names.map((name) => `    ${name}`));
      for (const problem of problems) lines.push("", `  ⚠ ${problem}`);
    }
    if (note !== undefined) lines.push(...(operations === undefined ? [] : [""]), `${failed === true ? "✖ " : ""}${operations === undefined ? `${api}: ` : "  "}${note}`);
    if (changes !== undefined) {
      lines.push("", changes.length === 0 ? `  Nothing changed since ${base}` : `  Changed since ${base}:`);
      for (const kind of KINDS) for (const c of changes) if (c.kind === kind) lines.push(`    ${MARK[kind]} ${c.operation}: ${c.before === undefined ? `new, ${c.after}` : c.after === undefined ? `gone, was ${c.before}` : `${c.before} → ${c.after}`}`);
    }
    return lines.map((l) => visible(l)).join("\n");
  });
  return `${blocks.join("\n\n")}\n`;
}
