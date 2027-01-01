/** Where the programs are that we start. Without imports of ours: the GitHub Action uses it too. */
import { existsSync, statSync } from "node:fs";
import { dirname, join, win32 } from "node:path";

/**
 * What to start for the name of a program. Windows looks in the folder that it is to run in before it looks in PATH,
 * and that folder can be somebody else's repository, with a git.exe of its own. So there, this is the whole path.
 */
export function program(name: string, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform !== "win32") return name;
  const system = win32.join(env["SystemRoot"] ?? "C:\\Windows", "System32");
  // A folder in quotes can have a ";" in its name
  for (const entry of (env["PATH"] ?? env["Path"] ?? "").match(/(?:"[^"]*"|[^;"])+/g) ?? []) {
    const folder = entry.replaceAll('"', "").trim();
    // "." or "bin" would be in the folder that it runs in, and "\bin" or "C:bin" on the drive of it
    if (!/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder)) continue;
    for (const extension of [".com", ".exe"]) {
      const file = win32.join(folder, name + extension);
      if (isFile(file)) return file;
    }
  }
  // Not the name alone: when there is none, this fails as a program that isn't installed
  return win32.join(system, `${name}.exe`);
}

/** What to start for npm or npx, and its first arguments. On Windows they are .cmd files, which need a shell; their script runs with Node instead. */
export function npmCommand(name: "npm" | "npx" = "npm"): [string, string[]] {
  if (process.platform !== "win32") return [name, []];
  const bundled = join(dirname(process.execPath), "node_modules", "npm", "bin");
  const other = process.env["npm_execpath"];
  const folder = existsSync(bundled) || other === undefined ? bundled : dirname(other);
  return [process.execPath, [join(folder, `${name}-cli.js`)]];
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
