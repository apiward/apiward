/** `apiward attest verify`: whether the files of a release are those of its manifest. */
import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { visible } from "@apiward/engine";
import { ManifestProblem, sha256, type AttestedApi, type FileHash, type Manifest } from "./manifest.ts";
import { filesMatching } from "./patterns.ts";

export interface Comparison {
  /** How many files are as they were. */
  readonly same: number;
  readonly changed: readonly string[];
  readonly missing: readonly string[];
  /** Files that weren't there, and that make the API mean something else. */
  readonly added: readonly string[];
}

export interface Verified {
  readonly ok: boolean;
  readonly apis: readonly ({ readonly id: string; readonly version?: string } & Comparison)[];
  /** Only if it was asked for. */
  readonly policy?: Comparison;
}

export async function verifyManifest(manifest: Manifest, folder: string, options: { readonly only: readonly string[]; readonly policy: boolean }): Promise<Verified> {
  const unknown = options.only.filter((id) => !manifest.apis.some((a) => a.id === id));
  if (unknown.length > 0) throw new ManifestProblem(`the manifest has no API ${unknown.join(", ")}; it has ${manifest.apis.map((a) => a.id).join(", ")}`);
  const root = resolve(folder);
  const compare = async (files: readonly FileHash[], added: readonly string[]): Promise<Comparison> => {
    const changed: string[] = [];
    const missing: string[] = [];
    for (const { path, sha256: expected } of files) {
      const bytes = await read(join(root, path));
      if (bytes === undefined) missing.push(path);
      else if (sha256(bytes) !== expected) changed.push(path);
    }
    return { same: files.length - changed.length - missing.length, changed, missing, added };
  };
  const apis: Verified["apis"][number][] = [];
  for (const api of manifest.apis) {
    if (options.only.length > 0 && !options.only.includes(api.id)) continue;
    apis.push({ id: api.id, ...(api.version !== undefined ? { version: api.version } : {}), ...(await compare(api.files, await addedTo(api, root, resolve(root, dirname(manifest.policy.config))))) });
  }
  const policy = options.policy ? await compare(manifest.policy.files, await nowThere(manifest.policy.absent, root)) : undefined;
  return { ok: [...apis, ...(policy !== undefined ? [policy] : [])].every((c) => c.changed.length + c.missing.length + c.added.length === 0), apis, ...(policy !== undefined ? { policy } : {}) };
}

/** Undefined if there is no such file. One that can't be read is an error, and not the same. */
async function read(path: string): Promise<Uint8Array | undefined> {
  try {
    return (await stat(path)).isFile() ? await readFile(path) : undefined;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw new ManifestProblem(`${path} can't be read (${code})`);
  }
}

/** Which of the files that weren't there are there now. */
async function nowThere(absent: readonly string[], root: string): Promise<string[]> {
  const added: string[] = [];
  for (const path of absent) if ((await read(join(root, path))) !== undefined) added.push(path);
  return added;
}

async function addedTo(api: AttestedApi, root: string, configFolder: string): Promise<string[]> {
  const added = await nowThere(api.absent ?? [], root);
  if (api.patterns === undefined) return added;
  const found = await filesMatching(root, configFolder, api.patterns).catch((err: NodeJS.ErrnoException) => {
    throw new ManifestProblem(`${err.path ?? root} can't be read (${err.code})`);
  });
  if (found === undefined) throw new ManifestProblem(`a pattern of ${api.id} leads out of the folder: ${api.patterns.join(", ")}`);
  const known = new Set(api.files.map((f) => f.path));
  return [...added, ...found.filter((path) => !known.has(path))];
}

const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

export function verifiedText(result: Verified, manifest: Manifest, name: string): string {
  const lines: string[] = [];
  const say = (what: string, c: Comparison) => {
    if (c.changed.length + c.missing.length + c.added.length === 0) return void lines.push(`✔ ${what}: ${files(c.same)}, as attested`);
    lines.push(`✖ ${what}: not what was attested`, ...c.changed.map((p) => `    changed  ${p}`), ...c.missing.map((p) => `    missing  ${p}`), ...c.added.map((p) => `    added    ${visible(p)}`));
  };
  for (const a of result.apis) say(a.version === undefined ? a.id : `${a.id} ${a.version}`, a);
  if (result.policy !== undefined) say("rules", result.policy);
  const { source, base } = manifest;
  lines.push(
    "",
    `${name}: Apiward ${manifest.apiward}${source !== undefined ? `, commit ${source.commit.slice(0, 12)}${source.modified ? " with other changes" : ""}` : ""}${base !== undefined ? `, compared with ${base.commit.slice(0, 12)}` : ", not compared with an earlier version"}`,
    `Rules: ${manifest.policy.digest.slice(0, 12)}${result.policy === undefined ? " (the files with the rules weren't looked at; --policy does that)" : ""}`,
  );
  const remote = manifest.apis.filter((a) => result.apis.some((r) => r.id === a.id) && a.remoteReferences !== undefined).map((a) => a.id);
  if (remote.length > 0) lines.push(`${remote.join(", ")}: refers to other servers, and what is there was never attested`);
  return `${lines.join("\n")}\n`;
}
