/** The `files` patterns of an API in a manifest. A manifest can come from anywhere, so they never lead out of the folder, and are only compared with names. */
import { readdir } from "node:fs/promises";
import { matchesGlob, posix, relative, resolve, sep } from "node:path";
import { skipsFor, startOf } from "../project.ts";

/** As in the config, but from its folder and with `/`, however it is written there. */
export function portablePattern(folder: string, pattern: string): string {
  const written = sep === "\\" ? pattern.replaceAll("\\", "/") : pattern;
  const start = startOf(written);
  return posix.join(relative(folder, resolve(folder, start)).split(sep).join("/"), written.slice(start.length));
}

/** How many ways through a pattern somebody can be made to wait for. */
const MOST = { alternatives: 1000, starsInName: 4, folders: 4 };

/** Why a pattern can't be used, or undefined. */
export function patternProblem(pattern: string): string | undefined {
  if (/^(?:[a-z]:|\/)|\\/i.test(pattern)) return "it isn't relative";
  const rest = pattern.slice(startOf(pattern).length);
  if (/(?:^|[/,{(|])\.\.(?:[/,})|]|$)/.test(rest)) return "it can lead out of the folder";
  if (/[!?+*@]\(/.test(rest)) return "it has a group such as +(a|b)";
  // `{1..9999}` is a list too
  if (rest.includes("..")) return "it has a range";
  let alternatives = 1;
  let commas = 0;
  for (const c of rest) {
    if (c === ",") commas++;
    else if (c === "{" || c === "}") {
      alternatives *= commas + 1;
      commas = 0;
    }
    if (alternatives > MOST.alternatives) return "it has too many alternatives";
  }
  const names = rest.split("/");
  if (names.filter((n) => n.includes("**")).length > MOST.folders || names.some((n) => n.replaceAll("**", "").split("*").length - 1 > MOST.starsInName)) return "it has too many *";
  return undefined;
}

/** The files below `root` that fit one of these, as paths from there. Undefined if a pattern starts outside. */
export async function filesMatching(root: string, folder: string, patterns: readonly string[]): Promise<string[] | undefined> {
  const found = new Set<string>();
  for (const pattern of patterns) {
    const start = resolve(folder, startOf(pattern));
    if (relative(root, start).split(sep)[0] === ".." || resolve(root, relative(root, start)) !== start) return undefined;
    const rest = pattern.slice(startOf(pattern).length);
    const skips = skipsFor(folder, pattern);
    const deep = rest.includes("**") ? Infinity : rest.split("/").length;
    const left = [{ path: start, depth: 1 }];
    for (let at = left.pop(); at !== undefined; at = left.pop()) {
      const { path, depth } = at;
      const entries = await readdir(path, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT" || err.code === "ENOTDIR") return [];
        throw err;
      });
      for (const e of entries) {
        const own = resolve(path, e.name);
        if (skips(own)) continue;
        if (e.isDirectory()) {
          if (depth < deep) left.push({ path: own, depth: depth + 1 });
        } else if (matchesGlob(relative(start, own).split(sep).join("/"), rest)) found.add(relative(root, own).split(sep).join("/"));
      }
    }
  }
  return [...found].sort();
}
