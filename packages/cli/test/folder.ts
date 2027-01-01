/** A folder of its own for the files of a test, and the CLI in it. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

export interface Ran {
  readonly status: number | null;
  readonly out: string;
  readonly err: string;
  /** Both outputs. */
  readonly all: string;
}

export interface Folder {
  readonly dir: string;
  /** What isn't text is written as JSON. Gives the name. */
  readonly write: (name: string, content: unknown) => string;
  readonly read: (name: string) => string;
  readonly run: (...args: string[]) => Ran;
}

/** The CLI in a folder, until it ends. */
export function runIn(dir: string, args: readonly string[], env: Readonly<Record<string, string>> = {}): Ran {
  const r = spawnSync(process.execPath, [MAIN, ...args], { cwd: dir, encoding: "utf8", timeout: 120_000, env: { ...process.env, NO_COLOR: "1", ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

/** Deleted after the test that made it, or after those of the file. */
export function folder(files: Readonly<Record<string, unknown>> = {}, env: Readonly<Record<string, string>> = {}): Folder {
  // Without links on the way, such as /var on a Mac: the command sees its folder like that
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "apiward-test-")));
  after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const write = (name: string, content: unknown) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
    return name;
  };
  for (const [name, content] of Object.entries(files)) write(name, content);
  return {
    dir,
    write,
    read: (name) => readFileSync(join(dir, name), "utf8"),
    run: (...args) => runIn(dir, args, env),
  };
}
