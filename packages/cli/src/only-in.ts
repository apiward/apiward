/** Which files descriptions can lead to. Everywhere for a person on the command line, and only the project for an agent. */
import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";

/** Whether a path that `relative` gave is outside of the folder. */
export const leavesFolder = (from: string): boolean => from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from);

let roots: readonly string[] | undefined;

/** From here on, a `$ref` can't lead out of this folder. */
export function onlyIn(folder: string): void {
  // Windows has short names too, such as RUNNER~1, and a real path has the long ones
  roots = [folder, realpathSync.native(folder)];
}

export const isLimited = (): boolean => roots !== undefined;

/** Whether a file with this path can be read, if there is one. */
export const canRead = (path: string): boolean => roots === undefined || roots.some((root) => !leavesFolder(relative(root, path)));
