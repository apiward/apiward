/** Which files a project can lead to. Everywhere for a person on the command line, and only the project for an agent. */
import { readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Whether a path that `relative` gave is outside of the folder. */
export const leavesFolder = (from: string): boolean => from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from);

let roots: readonly string[] | undefined;

/** From here on, nothing in the project can lead out of this folder. */
export function onlyIn(folder: string): void {
  // Windows has short names too, such as RUNNER~1, and a real path has the long ones
  roots = [folder, realpathSync.native(folder)];
}

export const isLimited = (): boolean => roots !== undefined;

/** Whether a path is in the project, without a look at links. */
export const inProject = (path: string): boolean => roots === undefined || roots.some((root) => !leavesFolder(relative(root, path)));

/** Whether a file with this path can be read, if there is one: links can lead out of the project. */
export const canRead = (path: string): boolean => roots === undefined || (inProject(path) && inProject(realOf(path)));

/** The same for rules: packs from npm can be installed in a folder above, which Node looks in too. */
export function canReadRules(path: string): boolean {
  if (canRead(path)) return true;
  const real = realOf(path);
  return (roots ?? []).some((root) => {
    for (let dir = root, above = dirname(root); above !== dir; dir = above, above = dirname(dir)) {
      const modules = join(above, "node_modules");
      // With pnpm and workspaces, that folder can be a link itself
      if (!leavesFolder(relative(modules, real)) || !leavesFolder(relative(realOf(modules), real))) return true;
    }
    return false;
  });
}

/** Something in the project leads out of it. */
export class OutsideProject extends Error {
  constructor(what: string) {
    super(`${what} is outside the project's folder, so it isn't read`);
  }
}

/** Stops when a pattern finds files outside, without their names. */
export function staysInside(pattern: string, dir: string, found: readonly string[], can: (path: string) => boolean = canRead): void {
  if (!isLimited()) return;
  const start = pattern.split(/[*?[{]/, 1)[0] ?? "";
  const folder = start === pattern ? pattern : dirname(`${start}x`);
  if (!can(resolve(dir, folder)) || found.some((f) => !can(resolve(dir, f)))) throw new OutsideProject(`"${pattern}"`);
}

/** Where a path leads, also if nothing is there: otherwise the answer would tell. */
function realOf(path: string, links = 0): string {
  try {
    return realpathSync.native(path);
  } catch {
    const above = dirname(path);
    if (above === path || links > 40) return path;
    const here = join(realOf(above, links), basename(path));
    try {
      return realOf(resolve(dirname(here), readlinkSync(here)), links + 1);
    } catch {
      return here; // not a link
    }
  }
}
