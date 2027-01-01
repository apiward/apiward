/**
 * The `files` patterns of an API in a manifest. A manifest can come from anywhere, so a pattern is only compared with
 * the names in the folder, in time that grows with the length of both, and never leads out of it. Upper and lower case
 * count on every system: the same files have to give the same result.
 */
import { byText } from "@apiward/engine";
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { posix, relative, resolve, sep } from "node:path";
import { skipsFor, startOf } from "../project.ts";

/** As in the config, but from its folder and with `/`, however it is written there. */
export function portablePattern(folder: string, pattern: string): string {
  const written = sep === "\\" ? pattern.replaceAll("\\", "/") : pattern;
  const start = startOf(written);
  return posix.join(relative(folder, resolve(folder, start)).split(sep).join("/"), written.slice(start.length));
}

/** `{a,b}` and `{a,b}` are four. */
const MOST_ALTERNATIVES = 200;

/** Why a pattern can't be used, or undefined. */
export function patternProblem(pattern: string): string | undefined {
  if (/(?:^(?:[a-z]:|\/))|\\/i.test(pattern)) return "it isn't relative";
  const rest = pattern.slice(startOf(pattern).length);
  if (/[!?+*@]\(/.test(rest)) return "it has a group such as +(a|b)";
  const all = alternatives(rest);
  if (all === undefined) return `its braces don't fit together, or stand for more than ${MOST_ALTERNATIVES} patterns`;
  // `{1..9}` too, which is a list of numbers
  if (rest.includes("..") || all.some((a) => a.split("/").includes(".."))) return "it has two dots in a row";
  if (all.some((a) => a.split("/").some((name) => partsOf(name) === undefined))) return "it has a list in brackets that isn't one of characters";
  return undefined;
}

/** A pattern without braces for each choice. Undefined for too many. */
function alternatives(pattern: string): string[] | undefined {
  const done: string[] = [];
  const left = [pattern];
  for (let p = left.pop(); p !== undefined; p = left.pop()) {
    const close = p.indexOf("}");
    const open = close === -1 ? p.indexOf("{") : p.lastIndexOf("{", close);
    if (open === -1 && close === -1) done.push(p);
    else if (open === -1 || close === -1) return undefined;
    // From the inside out: these have no braces of their own
    else for (const choice of p.slice(open + 1, close).split(",")) left.push(p.slice(0, open) + choice + p.slice(close + 1));
    if (done.length + left.length > MOST_ALTERNATIVES) return undefined;
  }
  return done;
}

const ANY = Symbol("any number of them");
type Part = typeof ANY | ((char: string) => boolean);

/** What a name has to be made of. Undefined if it can't be read. */
function partsOf(name: string): Part[] | undefined {
  const parts: Part[] = [];
  const chars = [...name];
  let i = 0;
  while (i < chars.length) {
    const c = chars[i] as string;
    if (c === "*") {
      if (parts.at(-1) !== ANY) parts.push(ANY);
    } else if (c === "?") parts.push(() => true);
    else if (c === "[") {
      const not = chars[i + 1] === "!" || chars[i + 1] === "^";
      const from = i + (not ? 2 : 1);
      const end = chars.indexOf("]", from + 1);
      if (end === -1 || chars.slice(from, end).includes("[")) return undefined;
      const wanted: [string, string][] = [];
      for (let k = from; k < end; k++) {
        const isRange = chars[k + 1] === "-" && k + 2 < end;
        wanted.push([chars[k] as string, chars[isRange ? k + 2 : k] as string]);
        if (isRange) k += 2;
      }
      parts.push((x) => wanted.some(([low, high]) => x >= low && x <= high) !== not);
      i = end;
    } else parts.push((x) => x === c);
    i++;
  }
  return parts;
}

/** Whether the items fit the parts, of which some stand for any number. Only the last of those before a place has to be tried again. */
function fits<P, I>(parts: readonly P[], items: readonly I[], isAny: (part: P) => boolean, one: (part: P, item: I) => boolean): boolean {
  let p = 0;
  let any = -1;
  let from = 0;
  for (let i = 0; i < items.length; ) {
    if (p < parts.length && isAny(parts[p] as P)) {
      any = p++;
      from = i;
    } else if (p < parts.length && one(parts[p] as P, items[i] as I)) {
      p++;
      i++;
    } else if (any !== -1) {
      p = any + 1;
      i = ++from;
    } else return false;
  }
  while (p < parts.length && isAny(parts[p] as P)) p++;
  return p === parts.length;
}

/** Tells whether a path fits. As everywhere, wildcards don't stand for a dot at the start of a name. */
function matcher(pattern: string): (path: string) => boolean {
  const all = (alternatives(pattern) ?? []).map((a) =>
    posix.normalize(a).split("/").map((name) => (name === "**" ? ANY : { parts: partsOf(name) ?? [], dot: name.startsWith(".") })),
  );
  return (path) => {
    const names = path.split("/").map((name) => [...name]);
    return all.some((folders) => {
      const hidden = names.some((n) => n[0] === ".");
      // A `**` never goes through a hidden folder, so where one is, a name has to say so
      if (hidden && !folders.some((f) => f !== ANY && f.dot)) return false;
      return fits(folders, names, (f) => f === ANY, (f, name) => f !== ANY && (name[0] !== "." || f.dot) && fits(f.parts, name, (x) => x === ANY, (x, char) => x !== ANY && x(char)));
    });
  };
}

/** Where a pattern looks, and for what. */
interface Search {
  readonly start: string;
  readonly skips: (path: string) => boolean;
  readonly isWanted: (path: string) => boolean;
  /** How many folders deep. */
  readonly depth: number;
}

/** Undefined if a pattern starts outside of `root`. */
function searchesFor(root: string, folder: string, patterns: readonly string[]): Search[] | undefined {
  const all: Search[] = [];
  for (const pattern of patterns) {
    const start = resolve(folder, startOf(pattern));
    const place = relative(root, start);
    if (place.split(sep)[0] === ".." || resolve(root, place) !== start) return undefined;
    const rest = pattern.slice(startOf(pattern).length);
    all.push({ start, skips: skipsFor(folder, pattern), isWanted: matcher(rest), depth: rest.includes("**") ? Infinity : rest.split("/").length });
  }
  return all;
}

const slashed = (from: string, to: string) => relative(from, to).split(sep).join("/");

/** Whether a path, from `root`, fits one of the patterns. */
export function patternsFit(root: string, folder: string, patterns: readonly string[]): (path: string) => boolean {
  const all = searchesFor(root, folder, patterns) ?? [];
  return (path) => {
    const own = resolve(root, path);
    return all.some(({ start, skips, isWanted }) => !skips(own) && !slashed(start, own).startsWith("../") && isWanted(slashed(start, own)));
  };
}

/** The files below `root` that fit one of these, as paths from there. Undefined if a pattern starts outside. */
export async function filesMatching(root: string, folder: string, patterns: readonly string[]): Promise<string[] | undefined> {
  const found = new Set<string>();
  const searches = searchesFor(root, folder, patterns);
  for (const { start, skips, isWanted, depth } of searches ?? []) {
    const left = [{ path: start, level: 1 }];
    for (let at = left.pop(); at !== undefined; at = left.pop()) {
      // Folders that can't be read are passed over, as in the check
      const entries: Dirent[] = await readdir(at.path, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const own = resolve(at.path, e.name);
        if (skips(own)) continue;
        if (!e.isDirectory()) {
          if (isWanted(slashed(start, own))) found.add(slashed(root, own));
        } else if (at.level < depth) left.push({ path: own, level: at.level + 1 });
      }
    }
  }
  return searches && [...found].sort(byText);
}
