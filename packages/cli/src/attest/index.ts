/** `apiward attest`: a manifest of exactly what passed, for a release. */
import { readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diffExitCode, get, getString, HostError, severityFor, type ApiSpec, type CheckResult, type DiffResult, type Host, type ProjectConfig, visible, type SeveritySetting } from "@apiward/engine";
import { remoteRefUnchecked } from "@apiward/format-openapi";
import { diffWithBase } from "../diff-base.ts";
import type { ApiDiff, GitRevisionHost } from "../diff.ts";
import { BREAKING_CHANGES, comparesMandatory, gatedExitCode, gateFor, trafficRulesIn, verifyGates } from "../gate.ts";
import { NodeHost } from "../node-host.ts";
import { LOCK_FILE } from "../packs.ts";
import { startOf } from "../project.ts";
import { checkViews, notesOf, packs, prepare, today, unusableWaivers, VERSION, type View } from "../runner.ts";
import { filesMatching, portablePattern } from "./patterns.ts";
import { sourceOf } from "./source.ts";
import { parseManifest, policyDigest, sha256, type AttestedApi, type ChangeSummary, type FileHash, type Manifest, type Policy } from "./manifest.ts";

/** It can't be attested, for a reason that isn't a rule or a breaking change. */
export class AttestProblem extends Error {}

export interface Attested {
  /** Missing when something failed. */
  readonly manifest?: Manifest;
  /** Why there is none. */
  readonly failures: readonly string[];
  readonly notes: readonly string[];
  readonly exitCode: number;
}

/** What was read, by address. A file that changes in between would have a hash of something that nobody checked. */
class Seen {
  private readonly hashes = new Map<string, string | undefined>();
  private problem: AttestProblem | undefined;

  /** A host for one API. `files` gets everything that is read through it. */
  hostFor(files: Map<string, string | undefined>): Host {
    const disk = new NodeHost((uri, bytes) => void files.set(uri, this.add(uri, bytes)));
    return {
      readText: async (uri) => {
        try {
          return await disk.readText(uri);
        } catch (err) {
          // Such as a file without permission: a baseline can accept that it can't be read, but there is no hash of it
          if (uri.startsWith("file:") && !files.has(uri)) this.problem ??= new AttestProblem(err instanceof HostError ? err.message : String(err));
          throw err;
        }
      },
    };
  }

  add(uri: string, bytes: Uint8Array | undefined): string | undefined {
    const hash = bytes === undefined ? undefined : sha256(bytes);
    if (this.hashes.has(uri) && this.hashes.get(uri) !== hash) this.problem ??= new AttestProblem(`${fileURLToPath(uri)} changed while it was checked; try again`);
    this.hashes.set(uri, hash);
    return hash;
  }

  /** Whoever reads a file can take an error for one of the description, so it is kept until here. */
  verify(): void {
    if (this.problem !== undefined) throw this.problem;
  }
}

export async function attest(load: () => Promise<ProjectConfig>, options: { readonly only: readonly string[]; readonly context?: string | undefined; readonly base?: GitRevisionHost | undefined }): Promise<Attested> {
  const { only, base } = options;
  const failures: string[] = [];
  const notes: string[] = [];
  const seen = new Seen();
  const read = async () => {
    const config = await load();
    return { config, views: await prepare(config, only, { readOnly: true, context: options.context }) };
  };
  // Only the config says which files have the rules. They are hashed, read again, and hashed again at the end: so what was used is what the hashes are of
  const first = await read();
  if (first.config.apis.length === 0) throw new AttestProblem("there are no APIs in the config, so there is nothing to attest");
  await policyFiles(first.config, first.views, seen);
  const { config, views } = await read();
  const context = options.context ?? config.context;
  let exitCode = 0;

  const checked: { readonly spec: ApiSpec; readonly result: CheckResult["apis"][number]; readonly remote: number; readonly files: ReadonlyMap<string, string | undefined> }[] = [];
  for (const view of views) {
    for (const spec of view.run.apis) {
      const files = new Map<string, string | undefined>();
      const { result, remote } = await checkOne(view, spec, { host: seen.hostFor(files), context });
      seen.verify();
      const [api] = result.apis;
      if (api === undefined) throw new Error(`${spec.id} was not checked`);
      checked.push({ spec, result: api, remote, files });
      notes.push(...unusableWaivers(result));
      const code = gatedExitCode(result, config);
      exitCode = Math.max(exitCode, code);
      if (code === 3) failures.push(`${spec.id} can't be checked: ${api.toolErrors.join("; ")}`);
      else if (code === 1) failures.push(`${spec.id} doesn't pass: apiward check --context ${context}${only.length > 0 ? ` --api ${spec.id}` : ""} says why`);
    }
  }
  notes.unshift(...notesOf(views));
  checked.sort((a, b) => config.apis.findIndex((x) => x.id === a.spec.id) - config.apis.findIndex((x) => x.id === b.spec.id));

  const again = new Map<string, string | undefined>();
  const diffs = base && (await diffWithBase(config, base, { only, head: seen.hostFor(again), choices: { today: today() } }));
  seen.verify();
  for (const d of diffs ?? []) {
    const code = d.result !== undefined ? diffExitCode(d.result) : d.failed ? 3 : 0;
    exitCode = Math.max(exitCode, code);
    if (code === 3) failures.push(`${d.api} can't be compared: ${d.note ?? d.result?.toolErrors.join("; ")}`);
    else if (code === 2) failures.push(`${d.api} has ${d.result?.summary.failing} breaking change${d.result?.summary.failing === 1 ? "" : "s"}: apiward diff --base ${base?.rev} lists them`);
  }
  if (base === undefined) {
    const needs = checked.filter((c) => gateFor(config, c.spec.id)?.requireBase === true).map((c) => c.spec.id);
    if (needs.length > 0) throw new AttestProblem(`the gate has requireBase for ${needs.join(", ")}: say what to compare with, such as --base v1.4.0`);
  }
  if (failures.length > 0) return { failures, notes, exitCode };

  const policy = await policyFiles(config, views, seen);
  seen.verify();
  const configFolder = resolve(fileURLToPath(config.root));
  const patternsOf = (id: string) => config.apis.find((a) => a.id === id)?.files?.map((p) => portablePattern(configFolder, p));
  const root = commonFolder([
    configFolder,
    ...[...policy.files.keys(), ...checked.flatMap((c) => [...c.files.keys()])].map((uri) => dirname(fileURLToPath(uri))),
    ...checked.flatMap(({ spec }) => (patternsOf(spec.id) ?? []).map((p) => resolve(configFolder, startOf(p)))),
  ]);
  const pathOf = (uri: string) => relative(root, fileURLToPath(uri)).split(sep).join("/");
  // Two addresses can be one file, such as with a query
  const byPath = (files: ReadonlyMap<string, string | undefined>) => [...new Map([...files].map(([uri, hash]) => [pathOf(uri), hash]))].sort(([a], [b]) => (a < b ? -1 : 1));
  const hashed = (files: ReadonlyMap<string, string | undefined>): FileHash[] => byPath(files).flatMap(([path, hash]) => (hash === undefined ? [] : [{ path, sha256: hash }]));
  const absentIn = (files: ReadonlyMap<string, string | undefined>) => byPath(files).flatMap(([path, hash]) => (hash === undefined ? [path] : []));

  const apis: AttestedApi[] = [];
  for (const { spec, result, remote, files } of checked) {
    const patterns = patternsOf(spec.id);
    const version = spec.entry === undefined ? undefined : await versionOf(result.format, spec.entry, seen.hostFor(new Map()));
    const absent = absentIn(files);
    const gate = gateFor(config, spec.id);
    const notChecked = [...(base === undefined && gate !== undefined && comparesMandatory(gate) ? [BREAKING_CHANGES] : []), ...trafficRulesIn(gate)];
    if (notChecked.length > 0) notes.push(`${spec.id}: nothing here checks ${notChecked.join(", ")}, although the gate asks for ${notChecked.length === 1 ? "it" : "them"}; the manifest says so (breaking changes need --base, traffic/… needs apiward verify)`);
    if (patterns !== undefined) {
      const known = new Set(byPath(files).map(([path]) => path));
      const others = (await filesMatching(root, configFolder, patterns))?.filter((path) => !known.has(path)) ?? [];
      // Also when nothing changes, verifying would find these
      if (others.length > 0) throw new AttestProblem(`${spec.id}: its patterns fit files that weren't checked, such as ${others[0]}, so a manifest can't tell which are new`);
    }
    if (remote > 0) notes.push(`${spec.id} refers to other servers in ${remote} place${remote === 1 ? "" : "s"}, and nobody knows what is there; the manifest says so`);
    const diff = diffs?.find((d) => d.api === spec.id);
    if (diff !== undefined && diff.result === undefined) notes.push(`${spec.id}: ${diff.note ?? "there is nothing to compare it with"}`);
    const open = result.issues.filter((i) => i.suppressed === undefined);
    const amount = (severity: string) => open.filter((i) => i.severity === severity).length;
    apis.push({
      id: spec.id,
      ...(version !== undefined ? { version } : {}),
      format: result.format ?? "",
      specification: result.version ?? "",
      ...(patterns !== undefined ? { patterns } : { entry: pathOf(spec.entry as string) }),
      files: hashed(files),
      ...(absent.length > 0 ? { absent } : {}),
      ...(remote > 0 ? { remoteReferences: remote } : {}),
      check: { errors: amount("error"), warnings: amount("warn"), infos: amount("info"), accepted: result.issues.length - open.length },
      ...(notChecked.length > 0 ? { notChecked } : {}),
      ...(diff !== undefined ? { diff: changesOf(diff) } : {}),
    });
  }

  const policyWithout = { context, config: pathOf(config.uri), files: hashed(policy.files), absent: absentIn(policy.files), packs: policy.packs };
  const source = sourceOf(root, [...new Set([...policyWithout.files, ...apis.flatMap((a) => a.files)].map((f) => f.path))]);
  if (source?.modified === true) notes.push("some of the files aren't as in the current commit, and the manifest says so; commit first, then attest");
  const removed = (diffs ?? []).filter((d) => !checked.some((c) => c.spec.id === d.api)).flatMap((d) => (d.result !== undefined ? [{ id: d.api, ...summaryOf(d.result) }] : []));
  const manifest: Manifest = {
    manifestVersion: 1,
    apiward: VERSION,
    ...(source !== undefined ? { source } : {}),
    ...(base !== undefined ? { base: { commit: base.commit } } : {}),
    policy: { digest: policyDigest(policyWithout), ...policyWithout },
    apis,
    ...(removed.length > 0 ? { removed } : {}),
  };
  // What can't be verified later isn't worth writing, such as a path with a line break
  parseManifest(JSON.stringify(manifest), "the manifest");
  return { manifest, failures, notes, exitCode };
}

/** One API at a time, so that it is known which files are for which. */
async function checkOne(view: View, spec: ApiSpec, options: { readonly host: Host; readonly context: string }): Promise<{ result: CheckResult; remote: number }> {
  // References to other servers have to be known, also if the project doesn't want to hear about them
  const rule = remoteRefUnchecked.meta;
  const isOff = severityFor(spec.overrides?.get(rule.id) ?? view.run.overrides.get(rule.id) ?? rule.severity, options.context) === "off";
  const api: ApiSpec = isOff ? { ...spec, overrides: new Map<string, SeveritySetting>([...(spec.overrides ?? []), [rule.id, "info"]]) } : spec;
  const one: View = { ...view, run: { ...view.run, apis: [api] } };
  const result = await checkViews([one], { ...options, order: [spec.id] }, (v, rules) => verifyGates(v.config, { ...v.run, apis: [spec] }, rules, { context: options.context, recommended: v.run.recommended }));
  const isRemote = (i: CheckResult["issues"][number]) => i.ruleId === rule.id;
  const remote = result.issues.filter(isRemote).length;
  if (!isOff) return { result, remote };
  return { result: { apis: result.apis.map((a) => ({ ...a, issues: a.issues.filter((i) => !isRemote(i)) })), issues: result.issues.filter((i) => !isRemote(i)) }, remote };
}

/** `info.version`: a format without one has no answer, and neither has one that can't be written on a line. */
async function versionOf(format: string | undefined, entry: string, host: Host): Promise<string | undefined> {
  const doc = packs.find((p) => p.id === format)?.parse(await host.readText(entry), entry).doc;
  const version = getString(get(doc?.root, "info"), "version")?.trim() ?? "";
  return version === "" || version.length > 200 || visible(version) !== version ? undefined : version;
}

/** Waivers can accept risky changes too. Those aren't counted, or it would look as if a breaking one was accepted. */
const summaryOf = ({ changes, summary: { breaking, risky, safe } }: DiffResult): ChangeSummary => ({ breaking, risky, safe, accepted: changes.filter((c) => c.class === "breaking" && c.acknowledged !== undefined).length });

const changesOf = (d: ApiDiff): NonNullable<AttestedApi["diff"]> => (d.result === undefined ? "new" : { ...(d.against !== undefined ? { against: d.against } : {}), ...summaryOf(d.result) });

/** What decides about the APIs. Packs from npm aren't files of the project; they have the checksum that `apiward.lock` has too. */
async function policyFiles(config: ProjectConfig, views: readonly View[], seen: Seen): Promise<{ files: Map<string, string | undefined>; packs: Policy["packs"] }> {
  const all = [...new Map(views.flatMap((v) => v.packs).map((p) => [p.dir, p])).values()];
  const installed = all.filter((p) => p.source === "npm").map((p) => `${p.dir}${sep}`);
  const isForeign = (dir: string) => installed.some((i) => `${dir}${sep}`.startsWith(i));
  const foreign = new Set(all.filter((p) => isForeign(p.dir)).flatMap((p) => p.hashed.map((path) => pathToFileURL(path).href)));
  const ids = new Set(views.flatMap((v) => v.run.apis.map((a) => a.id)));
  const uris = new Set([
    config.uri,
    config.waivers,
    `${config.root}${LOCK_FILE}`,
    ...config.apis.filter((a) => ids.has(a.id)).map((a) => a.baseline),
    ...all.flatMap((p) => p.hashed.map((path) => pathToFileURL(path).href)),
    ...views.flatMap((v) => [...v.run.packFiles, ...v.run.modules.map((m) => m.module)]),
  ]);
  const files = new Map<string, string | undefined>();
  for (const uri of uris) {
    if (foreign.has(uri)) continue;
    const bytes = await readFile(fileURLToPath(uri)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return undefined;
      throw new AttestProblem(`${fileURLToPath(uri)} can't be read (${err.code})`);
    });
    files.set(uri, seen.add(uri, bytes));
  }
  return { files, packs: all.map((p) => ({ name: p.manifest.name, version: p.manifest.version, integrity: p.integrity })).sort((a, b) => (a.name < b.name ? -1 : 1)) };
}

/** The folder that all of these are in. */
function commonFolder(folders: readonly string[]): string {
  let common = resolve(folders[0] as string);
  for (const folder of folders) {
    for (;;) {
      const below = relative(common, folder);
      if (below !== ".." && !below.startsWith(`..${sep}`) && resolve(common, below) === resolve(folder) && !/^[a-z]:/i.test(below)) break;
      const up = dirname(common);
      if (up === common) throw new AttestProblem(`${folder} is on another drive than the project, so there is no folder that has all files`);
      common = up;
    }
  }
  return common;
}
