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

/** The same for rules. Packs from npm can be installed in a folder above. */
export const canReadRules = (path: string): boolean => canRead(path) || realOf(path).split(sep).includes("node_modules");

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
