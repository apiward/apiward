import { execFile, execFileSync, spawnSync } from "node:child_process";
import { join, matchesGlob, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  byText,
  LongKeys,
  describeExpired,
  describeUses,
  diffApis,
  HostError,
  junitXml,
  loadConfig,
  observedText,
  removedApi,
  renderChangelog,
  toolsChangeText,
  usageText,
  type ApiConfig,
  type ApiGraph,
  type ApiUsage,
  type ChangeWaiver,
  type DiffResult,
  type FormatPack,
  type Host,
  type Lineage,
  type Observed,
  type ProjectConfig,
  type UsageSummary, } from "@apiward/engine";
import { diffConsumers } from "./consumers.ts";
import { GitFiles } from "./git-files.ts";
import { displayPath, noSuchApi, expandGlobs, skipsFor } from "./project.ts";
import { program } from "./programs.ts";
import { canReadUri, inProject, isLimited, OutsideProject, staysInside } from "./only-in.ts";
import { outside } from "./node-host.ts";

const execFileAsync = promisify(execFile);

const OUTSIDE = "is outside of the git repository";
const NOT_OURS = "is outside of the project";

const isUnread = (d: { readonly ruleId: string }) => d.ruleId.endsWith("/file-unreadable");

/** An agent can't read what is outside of the project, so nobody can say what it has. */
const isRefused = (err: unknown) => isLimited() && err instanceof HostError && err.code === "denied" && err.uri.startsWith("file:");

/**
 * Reads files as they were at a git revision (`git show <rev>:<path>`), so
 * `--base origin/main` needs no checkout. URIs are the working-tree URIs.
 */
export class GitRevisionHost implements Host {
  readonly rev: string;
  /** The commit that `rev` was at the start: a branch can move meanwhile, so everything is read from this. */
  readonly commit: string;
  readonly repoRoot: string;
  private readonly files: GitFiles;
  /** By path. */
  private readonly unknown = new Map<string, string>();
  /** Links and submodules, by path. Most descriptions never need them. */
  private special: ReadonlyMap<string, { readonly isLink: boolean; readonly hash: string }> | undefined;
  constructor(rev: string, cwd: string) {
    this.rev = rev;
    try {
      // Git resolves symbolic links. Keep the path as the caller knows it, so that its URIs are found in here.
      const [top = "", prefix = ""] = execFileSync(program("git"), ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n");
      const here = `${cwd.split(sep).join("/")}/`;
      this.repoRoot = here.endsWith(`/${prefix}`) ? here.slice(0, here.length - prefix.length - 1).split("/").join(sep) || sep : top;
      // As input, not as an argument: a revision can come from anywhere, and git would take "--output=x" for an option
      const found = execFileSync(program("git"), ["cat-file", "--batch-check"], { cwd, encoding: "utf8", input: `${rev}^{commit}\n`, stdio: ["pipe", "pipe", "ignore"] });
      const commit = /^([0-9a-f]{40,64}) commit \d+\n$/.exec(found)?.[1];
      if (commit === undefined) throw new Error("no such commit");
      this.commit = commit;
    } catch {
      throw new Error(`"${rev}" is not a git revision here (is this a git repository, and has the ref been fetched?)`);
    }
    this.files = new GitFiles(this.repoRoot);
  }

  close(): void {
    this.files.close();
  }

  async readText(uri: string): Promise<string> {
    const rel = this.relPath(uri);
    if (rel === undefined) throw new HostError("denied", uri, `outside the git repository: ${uri}`);
    if (!inProject(fileURLToPath(uri))) throw outside(uri);
    try {
      const text = await this.files.read(`${this.commit}:${rel}`);
      // Git has the target of a link as its text, and nothing behind a link to a folder or in a submodule
      if (text === undefined || (text.length < 4096 && !/[\n{]/.test(text))) {
        const behind = await this.behindLinks(rel);
        if (behind !== undefined) return behind;
        // Not the text of the link, which would look like a file without what is asked for
        const why = this.unknown.get(rel);
        if (why !== undefined) throw why === OUTSIDE || why === NOT_OURS ? outside(uri) : new HostError("not-found", uri);
      }
      if (text === undefined) throw new HostError("not-found", uri);
      return text;
    } catch (err) {
      if (err instanceof HostError) throw err;
    }
    try {
      return (await execFileAsync(program("git"), ["show", `${this.commit}:${rel}`], { cwd: this.repoRoot, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 })).stdout;
    } catch {
      throw new HostError("not-found", uri);
    }
  }

  /** Undefined if there is no link and no submodule on the way, or nothing where they lead. */
  private async behindLinks(path: string): Promise<string | undefined> {
    this.special ??= new Map(
      execFileSync(program("git"), ["ls-tree", "-r", "-z", this.commit], { cwd: this.repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
        .split("\0")
        .flatMap((line) => (/^1[26]0000 /.test(line) ? [[line.slice(line.indexOf("\t") + 1), { isLink: line.startsWith("12"), hash: line.split(/[ \t]/)[2] as string }] as const] : [])),
    );
    let left = path.split("/");
    let here = "";
    for (let links = 0; left.length > 0; ) {
      const [name, ...rest] = left as [string, ...string[]];
      const place = posix.join(here, name);
      const found = this.special.get(place);
      if (found === undefined) [here, left] = [place, rest];
      else if (!found.isLink) {
        const cwd = join(this.repoRoot, place);
        if (!inProject(join(cwd, ...rest))) {
          this.unknown.set(path, NOT_OURS);
          return undefined;
        }
        const { stdout } = await execFileAsync(program("git"), ["show", `${found.hash}:${rest.join("/")}`], { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 }).catch(() => ({ stdout: undefined }));
        // The commit of a submodule isn't always fetched
        if (stdout === undefined && !(await execFileAsync(program("git"), ["cat-file", "-e", `${found.hash}^{commit}`], { cwd }).then(() => true, () => false))) this.unknown.set(path, `is in the submodule ${place}, whose commit ${found.hash.slice(0, 7)} isn't fetched here`);
        return stdout;
      } else {
        const to = posix.join(here, (await this.files.read(found.hash)) ?? "");
        if (to === ".." || to.startsWith("../") || to.startsWith("/")) this.unknown.set(path, OUTSIDE);
        if (++links > 40 || this.unknown.has(path)) return undefined;
        [here, left] = ["", [...to.split("/"), ...rest]];
      }
    }
    if (here === path) return undefined;
    if (!inProject(join(this.repoRoot, here))) {
      this.unknown.set(path, NOT_OURS);
      return undefined;
    }
    return this.files.read(`${this.commit}:${here}`);
  }

  /** Files at the revision matching globs relative to `rootUri`. The files of rule packs are found in `every` folder. */
  listFiles(rootUri: string, patterns: readonly string[], every = false): string[] {
    const root = fileURLToPath(rootUri);
    const all = execFileSync(program("git"), ["ls-tree", "-r", "-z", "--name-only", this.commit], { cwd: this.repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean);
    // `./schema/*.graphql` and absolute patterns, as paths from the root
    for (const pattern of patterns) staysInside(pattern, root);
    const wanted = patterns.map((pattern) => ({ pattern: relative(root, resolve(root, pattern)).split(sep).join("/"), skips: every ? () => false : skipsFor(root, pattern) }));
    const out: string[] = [];
    for (const f of all) {
      const abs = `${this.repoRoot}${sep}${f.split("/").join(sep)}`;
      const rel = relative(root, abs).split(sep).join("/");
      // The same folders are skipped as on the disk, or their files would look removed
      if (wanted.some(({ pattern, skips }) => matchesGlob(rel, pattern) && !skips(abs))) out.push(pathToFileURL(abs).href);
    }
    return out.sort(byText);
  }

  /** Why nobody can say what a file had at the revision, although it can have been there. Undefined for one that wasn't. After `readText`. */
  unknownAt(uri: string): string | undefined {
    const path = this.relPath(uri);
    return path === undefined ? OUTSIDE : (this.unknown.get(path) ?? (this.ignoresAny([uri]) ? "is ignored by git" : undefined));
  }

  /** Whether git ignores one of these files, so that no revision has it. */
  ignoresAny(uris: readonly string[]): boolean {
    const paths = uris.flatMap((uri) => this.relPath(uri) ?? []);
    // Exit code 0: at least one. Files that are committed all the same don't count
    return paths.length > 0 && spawnSync(program("git"), ["check-ignore", "-z", "--stdin"], { cwd: this.repoRoot, input: paths.join("\0"), stdio: ["pipe", "ignore", "ignore"] }).status === 0;
  }

  private relPath(uri: string): string | undefined {
    if (!uri.startsWith("file:")) return undefined;
    const rel = relative(this.repoRoot, fileURLToPath(uri));
    return rel.startsWith("..") ? undefined : rel.split(sep).join("/");
  }
}

export interface ApiDiff {
  readonly api: string;
  /** Set when the API is compared with the API it supersedes. */
  readonly against?: string;
  /** Set when this is only about one client of the API, and what it uses by its `file`. */
  readonly consumer?: string;
  readonly file?: string;
  /** The first thing in its queries that the API never had. */
  readonly mistake?: string;
  readonly result?: DiffResult;
  /** Why there is nothing to compare (e.g. a new API). */
  readonly note?: string;
  /** Set when the API couldn't be read: exit code 3, with the reason in `note`. */
  readonly failed?: true;
  /** With a recording: how much of it was for the API as it was. */
  readonly traffic?: UsageSummary;
}

/** An API as it was, which recorded traffic is compared with. */
export interface BaseApi {
  readonly id: string;
  /** Where a GraphQL API is called. */
  readonly endpoint?: string;
  readonly retired?: true;
  readonly pack: FormatPack;
  readonly graph: ApiGraph;
}

/** What the traffic uses of each of these APIs. */
export type Observe = (apis: readonly BaseApi[]) => Promise<ReadonlyMap<BaseApi, ApiUsage>>;

export interface DiffChoices {
  readonly today: string;
  readonly trace?: boolean;
  readonly observe?: Observe | undefined;
}

export async function loadGraph(pack: FormatPack, host: Host, entry: string | undefined, files: readonly string[] | undefined): Promise<ApiGraph> {
  if (files !== undefined && pack.assembleFiles !== undefined) return pack.assembleFiles(files, host);
  return pack.assemble(entry ?? "", host);
}

async function exists(host: Host, uri: string | undefined): Promise<boolean> {
  if (uri === undefined) return false;
  try {
    await host.readText(uri);
    return true;
  } catch (err) {
    return isRefused(err); // it isn't known, and "new" or "gone" would be a guess
  }
}

/** An API as it was. `lost` says why it can't be compared: it refers to a file of which nobody can say what it had. */
export async function loadAtBase(pack: FormatPack, base: GitRevisionHost, head: Host, root: string, entry: string | undefined, files: readonly string[] | undefined): Promise<{ readonly graph: ApiGraph; readonly lost?: string }> {
  const missing = new Set<string>();
  const refused = new Set<string>();
  const noting: Host = {
    readText: (uri) =>
      base.readText(uri).catch((err: unknown) => {
        (isRefused(err) ? refused : missing).add(uri);
        throw err;
      }),
  };
  const graph = await loadGraph(pack, noting, entry, files);
  const named = (uri: string) => displayPath(uri, fileURLToPath(root));
  // Not one that was only a guess, which the graph says nothing about
  const first = [...refused].find((uri) => graph.diagnostics.some((d) => d.uri === uri && isUnread(d)));
  if (first !== undefined) return { graph, lost: `${named(first)} ${NOT_OURS}` };
  for (const uri of missing) {
    const why = base.unknownAt(uri);
    if (why !== undefined && (await exists(head, uri))) return { graph, lost: `${named(uri)} ${why}` };
  }
  return { graph };
}

/**
 * Diff every selected API against the base revision (FR-BC-1, FR-BC-3).
 * An API that is new at HEAD but `supersedes` one that existed is compared
 * with its predecessor, and its breaking changes are allowed.
 *
 * APIs are matched with the base revision's own config, so a spec that moved is
 * still compared with its old self, and an API that is gone is reported.
 */
export async function diffProject(
  config: ProjectConfig,
  packs: readonly FormatPack[],
  head: Host,
  base: GitRevisionHost,
  only: readonly string[],
  acknowledgements: readonly ChangeWaiver[],
  descriptions: (api: string) => boolean,
  { today, trace = false, observe }: DiffChoices,
): Promise<ApiDiff[]> {
  const out: ApiDiff[] = [];
  const selected = (a: ApiConfig) => only.length === 0 || only.includes(a.id);
  const baseApis = await apisAtBase(config, base);
  // A misspelled name must not look like an API without changes. One that is gone is still known at the base
  const unknown = only.filter((id) => ![...config.apis, ...baseApis].some((a) => a.id === id));
  if (unknown.length > 0) throw noSuchApi(config, unknown);

  const work: (ApiDiff | Pair)[] = [];
  for (const api of config.apis.filter(selected)) {
    const headFiles = api.files !== undefined ? await expandGlobs(config.root, api.files) : undefined;
    const pack = await pickPack(packs, head, api.format, api.entry ?? headFiles?.[0]);
    if (pack === undefined) {
      work.push({ api: api.id, note: await unreadable(head, api), failed: true });
      continue;
    }

    const previous = await findPrevious(config, baseApis, api, base);
    if (previous === undefined && baseApis.some((b) => b.id === api.id) && base.ignoresAny(headFiles ?? (api.entry === undefined ? [] : [api.entry]))) {
      // Not new: "no breaking changes" would be wrong
      work.push({ api: api.id, note: `git ignores its files, so ${base.rev} has no version to compare with; commit them, or compare two files with apiward diff <old> <new>`, failed: true });
    } else if (previous === undefined) work.push({ api: api.id, note: `new API (not in ${base.rev})` });
    else work.push({ now: api, pack, headFiles, previous });
  }

  // Which request is for which API can only be told with all of them, also those that aren't compared. Without a recording, one after the other is loaded and forgotten
  const observed = new Map<string, BaseApi>();
  /** Why an old version can't be compared. */
  const incomplete = new Map<ApiGraph, string>();
  const loadBefore = async (pack: FormatPack, entry: string | undefined, files: readonly string[] | undefined): Promise<ApiGraph> => {
    const { graph, lost } = await loadAtBase(pack, base, head, config.root, entry, files);
    if (lost !== undefined) incomplete.set(graph, lost);
    return graph;
  };
  if (observe !== undefined) {
    const add = async (source: ApiConfig, files: readonly string[] | undefined, pack: FormatPack | undefined) => {
      if (pack === undefined || observed.has(sourceKey(source))) return;
      observed.set(sourceKey(source), { id: source.id, pack, graph: await loadBefore(pack, source.entry, files), ...(source.endpoint !== undefined ? { endpoint: source.endpoint } : {}), ...(source.status === "retired" ? { retired: true as const } : {}) });
    };
    for (const w of work) if ("now" in w) await add(w.previous.source, w.previous.files, w.pack);
    for (const b of baseApis) {
      const files = b.files === undefined ? undefined : base.listFiles(config.root, b.files);
      await add(b, files, await pickPack(packs, base, b.format, b.entry ?? files?.[0]));
    }
  }
  const usage = await observe?.([...observed.values()]);

  for (const w of work) {
    if (!("now" in w)) {
      out.push(w);
      continue;
    }
    const { now: api, pack, headFiles, previous: { source, files, lineage } } = w;
    const known = observed.get(sourceKey(source));
    const before = known?.graph ?? (await loadBefore(pack, source.entry, files));
    const lost = incomplete.get(before);
    if (lost !== undefined) {
      const advice = lost.endsWith(NOT_OURS) ? "start apiward mcp in a folder that has both" : "make git have it, or compare two files with apiward diff <old> <new>";
      out.push({ api: api.id, note: `${lost}, so nobody can say what it had at ${base.rev}; ${advice}`, failed: true });
      continue;
    }
    const after = await loadGraph(pack, head, api.entry, headFiles);
    const acks = acknowledgements.filter((a) => a.api === undefined || a.api === api.id);
    const seen = known && usage?.get(known);
    const result = diffApis(before, after, pack, { lineage, today, root: config.root, acknowledgements: acks, descriptions: descriptions(api.id), trace, ...(seen !== undefined ? { usage: seen } : {}) });
    out.push({ api: api.id, ...(lineage === "successor" ? { against: source.id } : {}), result, ...trafficOf(seen) });
    // A new version may break them: they move to it when they are ready
    if (lineage === "same-version" && result.toolErrors.length === 0) out.push(...(await diffConsumers(api, { pack, host: head, before, after, options: { root: config.root, today, trace } })));
  }

  const usageOf = (api: ApiConfig) => {
    const known = observed.get(sourceKey(api));
    return known && usage?.get(known);
  };
  out.push(...removedApis(config, baseApis, base, selected, today, acknowledgements, usageOf));
  return out;
}

/** An API with what it is compared with. */
interface Pair {
  readonly now: ApiConfig;
  readonly pack: FormatPack;
  readonly headFiles: readonly string[] | undefined;
  readonly previous: NonNullable<Awaited<ReturnType<typeof findPrevious>>>;
}

/** Two versions can be compared with the same one. */
const sourceKey = (source: ApiConfig) => JSON.stringify([source.id, source.entry, source.files]);

const trafficOf = (usage: ApiUsage | undefined): Pick<ApiDiff, "traffic"> => {
  const traffic = usage?.summary();
  return traffic === undefined ? {} : { traffic };
};

/** Whether some API still describes the same files, possibly under another ID. */
function claimed(apis: readonly ApiConfig[], b: ApiConfig, except?: ApiConfig): boolean {
  return apis.some((a) => a !== except && sameSource(a, b));
}

/** What an API is compared with: itself at the base revision, or the API it supersedes. Undefined for a new API. */
export async function findPrevious(
  config: Pick<ProjectConfig, "apis" | "root">,
  baseApis: readonly ApiConfig[],
  api: ApiConfig,
  base: GitRevisionHost,
): Promise<{ source: ApiConfig; files?: string[]; lineage: Lineage } | undefined> {
  const at = async (source: ApiConfig, lineage: Lineage) => {
    if (source.files === undefined) return (await exists(base, source.entry)) ? { source, lineage } : undefined;
    const usual = base.listFiles(config.root, source.files);
    // The old pattern can have named a folder that is skipped, which is why it was corrected
    const files = usual.length > 0 ? usual : base.listFiles(config.root, source.files, true);
    return files.length > 0 ? { source, files, lineage } : undefined;
  };
  const sameId = baseApis.find((b) => b.id === api.id);
  const moved = sameId !== undefined && !claimed(config.apis, sameId, api);
  const prev = config.apis.find((a) => a.id === api.supersedes);
  return (await at(moved ? { ...api, entry: sameId.entry, files: sameId.files } : api, "same-version")) ?? (prev && (await at(prev, "successor")));
}

/** APIs that the base revision has and the project doesn't any more. */
export const goneApis = (config: Pick<ProjectConfig, "apis">, baseApis: readonly ApiConfig[]): ApiConfig[] => baseApis.filter((b) => !config.apis.some((a) => a.id === b.id) && !claimed(config.apis, b));

/** What it means for clients that they are gone. */
export function removedApis(
  config: Pick<ProjectConfig, "apis" | "root" | "uri">,
  baseApis: readonly ApiConfig[],
  base: GitRevisionHost,
  selected: (a: ApiConfig) => boolean,
  today: string,
  acknowledgements: readonly ChangeWaiver[],
  usageOf: (api: ApiConfig) => ApiUsage | undefined = () => undefined,
): ApiDiff[] {
  const out: ApiDiff[] = [];
  for (const b of goneApis(config, baseApis).filter(selected)) {
    const uri = b.entry ?? base.listFiles(config.root, b.files ?? [])[0];
    const relative = uri?.startsWith(config.root) ? uri.slice(config.root.length) : (uri ?? config.uri);
    const acks = acknowledgements.filter((a) => a.api === undefined || a.api === b.id);
    const usage = usageOf(b);
    out.push({ api: b.id, result: removedApi(b.id, relative, b.status === "retired", { today, acknowledgements: acks, ...(usage !== undefined ? { usage } : {}) }), ...trafficOf(usage) });
  }
  return out;
}

/** The APIs in the config as it was at the base revision; none if there was no valid config. */
export async function apisAtBase(config: Pick<ProjectConfig, "uri">, base: GitRevisionHost): Promise<readonly ApiConfig[]> {
  try {
    return loadConfig(await base.readText(config.uri), config.uri).config?.apis ?? [];
  } catch (err) {
    // Nobody could say which APIs are gone
    if (isRefused(err)) throw new OutsideProject(`the config at ${base.rev}`);
    return [];
  }
}

function sameSource(a: ApiConfig, b: ApiConfig): boolean {
  if (a.entry !== undefined || b.entry !== undefined) return a.entry === b.entry;
  return JSON.stringify(a.files) === JSON.stringify(b.files);
}

async function unreadable(host: Host, api: ApiConfig): Promise<string> {
  if (api.entry === undefined) return "no files match its `files` patterns, or they are not a recognized API description";
  if (!canReadUri(api.entry)) return `its entry file ${NOT_OURS}`;
  return (await exists(host, api.entry)) ? "not a recognized API description" : "its entry file can't be read; if the API is gone, remove it from the config";
}

export async function diffFiles(packs: readonly FormatPack[], host: Host, a: string, b: string, lineage: Lineage, root: string, descriptions: boolean, { today, trace = false, observe }: DiffChoices): Promise<ApiDiff> {
  const pack = await pickPack(packs, host, undefined, b);
  if (pack === undefined) return { api: b, note: "not a recognized API description", failed: true };
  const name = (uri: string) => relative(fileURLToPath(root), fileURLToPath(uri)).split(sep).join("/") || uri;
  const base: BaseApi = { id: name(a), pack, graph: await pack.assemble(a, host) };
  const now = await pack.assemble(b, host);
  // "No changes" could be wrong
  const outside = [...base.graph.diagnostics, ...now.diagnostics].find((d) => isUnread(d) && !canReadUri(d.uri));
  if (outside !== undefined) return { api: name(b), note: `${name(outside.uri)} ${NOT_OURS}`, failed: true };
  const usage = (await observe?.([base]))?.get(base);
  const result = diffApis(base.graph, now, pack, { lineage, today, root, descriptions, trace, ...(usage !== undefined ? { usage } : {}) });
  return { api: name(b), result, ...trafficOf(usage) };
}

export async function pickPack(packs: readonly FormatPack[], host: Host, format: string | undefined, uri: string | undefined): Promise<FormatPack | undefined> {
  if (format !== undefined) return packs.find((p) => p.id === format);
  if (uri === undefined) return undefined;
  let text: string;
  try {
    text = await host.readText(uri);
  } catch {
    return undefined;
  }
  return packs.find((p) => p.detect(uri, text) > 0.5);
}

// ---------------------------------------------------------------------------
// Output

const MARK = { breaking: "✖", risky: "⚠", safe: "·" } as const;

export function formatDiffText(diffs: readonly ApiDiff[], options: { showSafe: boolean; baseRev?: string }): string {
  const lines: string[] = [];
  let failing = 0;
  let unread = 0;
  const clients = new Set<string>();
  const explained = new Set<string>(); // once per kind
  for (const d of diffs) {
    const title = titleOf(d, d.against && ` (compared with ${d.against}, its predecessor: breaking changes allowed)`);
    if (d.result === undefined) {
      if (d.failed) unread++;
      lines.push(`${d.failed ? "✖ " : ""}${title}: ${d.note ?? "nothing to compare"}`, "");
      continue;
    }
    const r = d.result;
    if (r.toolErrors.length > 0) {
      unread++;
      lines.push(`✖ ${title}: ${r.toolErrors.join("; ")}`, "");
      continue;
    }
    if (d.consumer === undefined) failing += r.summary.failing;
    else if (r.summary.failing > 0) clients.add(d.consumer);
    lines.push(r.afterVersion === undefined ? title : `${title}  ${r.beforeVersion} → ${r.afterVersion}`);
    // The same change in several media types (JSON, XML, form…) or answers reads identically: show it once.
    const keys = new LongKeys();
    const shown = new Map<string | number, { change: (typeof r.changes)[number]; count: number; statuses: Set<string>; observed: Map<string | number, Observed | undefined> }>();
    for (const c of r.changes) {
      if (c.class === "safe" && !options.showSafe) continue;
      const key = keys.of(`${c.class}\u0000${c.kind}\u0000${c.message}\u0000${c.fails}\u0000${c.expired === undefined ? "" : describeExpired(c.expired)}`);
      // Several can be about one place, such as an answer that two statuses share. Its requests count once
      const place = keys.of(`${c.before?.uri}#${c.before?.pointer}`);
      const seen = shown.get(key);
      const status = / response (\d\w\w|default) /i.exec(c.subject)?.[1];
      if (seen) {
        seen.count++;
        if (status !== undefined) seen.statuses.add(status);
        seen.observed.set(place, c.observed);
      } else shown.set(key, { change: c, count: 1, statuses: new Set(status === undefined ? [] : [status]), observed: new Map([[place, c.observed]]) });
    }
    for (const { change: c, count, statuses, observed } of shown.values()) {
      const loc = c.after ?? c.before;
      const atBase = c.after === undefined && options.baseRev !== undefined ? ` (in ${options.baseRev})` : "";
      const where = loc ? `  ${loc.uri}:${loc.start.line}:${loc.start.column}${atBase}` : "";
      const tag = c.acknowledged ? ` (acknowledged: ${c.acknowledged.reason})` : c.class === "breaking" && !c.fails ? " (allowed)" : "";
      const times = (statuses.size > 1 ? ` (in the answers ${[...statuses].join(", ")})` : count > 1 ? ` (×${count} media types)` : "") + (c.usedBy ? ` (${describeUses(c.usedBy)})` : "");
      lines.push(`  ${MARK[c.class]} ${c.class.padEnd(8)} ${c.message}${times}${tag}  ${c.kind}${where}`);
      const seen = observedText([...observed.values()]);
      if (seen !== undefined) lines.push(`      recorded:  ${seen}`);
      if (c.expired !== undefined) lines.push(`      expired:   it was ${describeExpired(c.expired)}`);
      if (c.fails) {
        if (c.instead !== undefined && !explained.has(c.kind)) lines.push(`      instead:   ${c.instead}`);
        explained.add(c.kind);
        // What to add to the waivers file if the break is intentional (FR-BC-4).
        const subject = count > 1 ? `${c.subject.split(" ").slice(0, 2).join(" ")} *` : c.subject;
        if (d.consumer === undefined) lines.push(`      to accept: - { change: ${c.kind}, api: ${d.api}, subject: ${JSON.stringify(subject)}, reason: "…" }`);
      }
    }
    const tools = r.tools && toolsChangeText(r.tools);
    if (tools !== undefined) lines.push(`  as tools for an AI agent: ${tools}`);
    const s = r.summary;
    if (d.consumer === undefined) lines.push(`  ${s.breaking} breaking, ${s.risky} risky, ${s.safe} safe${options.showSafe || s.safe === 0 ? "" : " (--show-safe to list)"}`);
    else {
      lines.push(s.failing > 0 ? `  to accept: change ${d.file} once those who look after ${d.consumer} agree` : s.breaking + s.risky === 0 ? "  ✔ What it uses still fits" : `  ${s.breaking} breaking, ${s.risky} risky`);
      if (d.mistake !== undefined) lines.push(`  ${r.unmet === 1 ? "Something in its queries" : `${r.unmet} things in its queries`} didn't fit before either${r.unmet === 1 ? "" : ", such as"}: ${d.mistake}`);
      else if (r.unmet !== undefined && r.unmet > 0) lines.push(`  ${r.unmet} of its expectations didn't hold before either: apiward diff ${d.file} <the API's file> shows ${r.unmet === 1 ? "it" : "them"}`);
    }
    if (d.traffic !== undefined) lines.push(`  ${usageText(d.traffic)}`);
    lines.push("");
  }
  if (failing > 0) lines.push(`✖ ${failing} breaking change${failing === 1 ? " fails" : "s fail"} this check`);
  if (clients.size > 0) lines.push(`✖ What ${[...clients].join(", ")} need${clients.size === 1 ? "s" : ""} no longer fits`);
  if (failing === 0 && clients.size === 0 && unread === 0) lines.push("✔ No breaking changes that fail this check");
  if (unread > 0) lines.push(`✖ ${unread} API${unread === 1 ? "" : "s"} could not be compared. Fix the errors above and try again`);
  return `${lines.join("\n")}\n`;
}

/** The API, or one of its clients. */
const titleOf = (d: ApiDiff, more = ""): string => (d.consumer === undefined ? `${d.api}${more}` : `${d.api}, as ${d.consumer} uses it (${d.file})`);

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The changes as JUnit XML: those that fail the run, and the other breaking and risky ones as skipped. */
export function formatDiffJunit(diffs: readonly ApiDiff[]): string {
  return junitXml(
    "apiward diff",
    diffs.map((d) => {
      const errors = d.result?.toolErrors ?? (d.failed ? [d.note ?? "can't be read"] : []);
      return {
        name: titleOf(d),
        cases: [
          ...errors.map((message) => ({ name: "can be compared", outcome: "error" as const, type: "input", message })),
          ...(d.result === undefined && !d.failed ? [{ name: "can be compared", outcome: "skipped" as const, message: d.note ?? "nothing to compare" }] : []),
          ...(d.result?.changes ?? [])
            .filter((c) => c.class !== "safe")
            .map((c) => {
              const at = c.after ?? c.before;
              const why = c.acknowledged ? `acknowledged: ${c.acknowledged.reason}` : c.class === "breaking" ? "allowed" : c.class;
              return {
                name: `${c.kind} ${c.subject}`,
                outcome: c.fails ? ("failure" as const) : ("skipped" as const),
                type: c.kind,
                message: c.fails ? c.message : `${c.message} (${why})`,
                details: [at ? `${at.uri}:${at.start.line}:${at.start.column}${c.after === undefined ? " (before the change)" : ""}` : "", c.usedBy !== undefined ? capital(describeUses(c.usedBy, 10)) : "", c.expired !== undefined ? `It was ${describeExpired(c.expired)}` : "", c.instead !== undefined ? `Instead: ${c.instead}` : "", c.observed !== undefined ? `Recorded: ${observedText([c.observed])}` : ""].filter(Boolean).join("\n"),
                ...(at ? { file: at.uri, line: at.start.line } : {}),
              };
            }),
        ],
      };
    }),
  );
}

export function formatDiffMarkdown(diffs: readonly ApiDiff[]): string {
  return diffs
    .map((d) => (d.result ? `${renderChangelog(d.result, { title: titleOf(d, d.against && ` (from ${d.against})`) })}${d.traffic ? `\n${usageText(d.traffic)}\n` : ""}` : `# ${titleOf(d)}\n\n${d.note ?? ""}\n`))
    .join("\n");
}
