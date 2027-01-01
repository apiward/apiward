/** Which commit files are from, and whether they are as in it. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Manifest } from "./manifest.ts";
import { program } from "../programs.ts";

function git(args: readonly string[], cwd: string, input?: string): string | undefined {
  const r = spawnSync(program("git"), args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "ignore"], ...(input !== undefined ? { input } : {}) });
  return r.status === 0 ? r.stdout : undefined;
}

const LINK = "120000";
const SUBMODULE = "160000";

/** Undefined outside of git. `isWanted` tells of a path whether it would be one of these files if it were there. */
export function sourceOf(root: string, paths: readonly string[], isWanted: (path: string) => boolean): Manifest["source"] {
  const commit = git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root)?.trim();
  const [top, prefix = ""] = git(["rev-parse", "--show-toplevel", "--show-prefix"], root)?.split("\n") ?? [];
  if (commit === undefined || top === undefined) return undefined;
  return { commit, ...(asCommitted(top, paths.map((path) => prefix + path), (path) => path.startsWith(prefix) && isWanted(path.slice(prefix.length))) ? {} : { modified: true as const }) };
}

/** Whether HEAD has these files as they are here, also behind links and in submodules. */
function asCommitted(top: string, paths: readonly string[], isWanted: (path: string) => boolean): boolean {
  const tracked = new Map<string, { readonly mode: string; readonly hash: string }>();
  for (const line of (git(["ls-tree", "-r", "-z", "HEAD"], top) ?? "").split("\0")) {
    const [mode = "", , hash = ""] = line.split(/[ \t]/, 3);
    if (hash !== "") tracked.set(line.slice(line.indexOf("\t") + 1), { mode, hash });
  }
  // Deleted here
  const given = new Set(paths);
  for (const path of tracked.keys()) if (!given.has(path) && isWanted(path)) return false;
  const files = new Set<string>();
  const inside = new Map<string, string[]>();
  for (const path of paths) {
    let left = path.split("/");
    let here = "";
    for (let links = 0; left.length > 0; ) {
      const [name, ...rest] = left as [string, ...string[]];
      const place = here === "" ? name : `${here}/${name}`;
      const known = tracked.get(place);
      if (known?.mode === SUBMODULE) {
        inside.set(place, [...(inside.get(place) ?? []), rest.join("/")]);
        break;
      }
      const target = linkAt(join(top, place));
      if (target === undefined) {
        if (rest.length === 0) files.add(place);
        [here, left] = [place, rest];
        continue;
      }
      if (known?.mode !== LINK || known.hash !== blobHash(target, known.hash.length) || ++links > 40) return false;
      const to = relative(top, resolve(top, here, target));
      if (to === ".." || to.startsWith(`..${sep}`) || isAbsolute(to)) return false;
      [here, left] = ["", [...to.split(sep), ...rest]];
    }
  }
  const names = [...files];
  if (names.some((n) => !tracked.has(n) || /(?:^")|[\r\n]/.test(n))) return false;
  // The same bytes, or what git makes of them when it stores them: it can change line ends then
  const isAs = (how: readonly string[]) => {
    const now = names.length === 0 ? [] : git(["hash-object", ...how, "--stdin-paths"], top, `${names.join("\n")}\n`)?.trim().split("\n");
    return names.map((n, i) => now?.[i] === tracked.get(n)?.hash);
  };
  const [stored, exact] = [isAs([]), isAs(["--no-filters"])];
  if (names.some((_, i) => stored[i] !== true && exact[i] !== true)) return false;
  return [...inside].every(([place, below]) => {
    const module = join(top, place);
    return git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], module)?.trim() === tracked.get(place)?.hash && asCommitted(module, below, (path) => isWanted(`${place}/${path}`));
  });
}

function linkAt(path: string): string | undefined {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true ? readlinkSync(path).split(sep).join("/") : undefined;
}

/** What git calls a text, in a repository with hashes of this length. */
function blobHash(text: string, length: number): string {
  const bytes = Buffer.from(text);
  return createHash(length === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}
