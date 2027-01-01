/** A folder of its own for the files of a test, and the CLI in it. */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** One test changes what `process` says. */
const NODE = process.execPath;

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
  const r = spawnSync(NODE, [MAIN, ...args], { cwd: dir, encoding: "utf8", timeout: 120_000, env: { ...process.env, NO_COLOR: "1", ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

export interface Launched {
  readonly proc: ChildProcessWithoutNullStreams;
  /** Both outputs so far. */
  readonly output: () => string;
  /** Waits for a text in them. */
  readonly until: (pattern: RegExp) => Promise<RegExpExecArray>;
}

const running: ChildProcessWithoutNullStreams[] = [];
const isRunning = (p: ChildProcessWithoutNullStreams) => p.exitCode === null && p.signalCode === null;
after(() => Promise.all(running.filter(isRunning).map((p) => new Promise((done) => (p.once("exit", done), p.kill("SIGKILL"))))));

/** The CLI in a folder, for a command that runs until it is stopped. That happens after the tests of the file at the latest. */
export function launch(dir: string, args: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): Launched {
  const proc = spawn(NODE, [MAIN, ...args], { cwd: dir, env: { ...process.env, NO_COLOR: "1", ...env } });
  running.push(proc);
  let out = "";
  for (const s of [proc.stdout, proc.stderr]) s.on("data", (d) => (out += d));
  const until = async (pattern: RegExp) => {
    for (let i = 0; i < 1000; i++) {
      const found = pattern.exec(out);
      if (found) return found;
      if (!isRunning(proc)) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`${pattern} did not come (exit code ${proc.exitCode}): ${out}`);
  };
  return { proc, output: () => out, until };
}

let root: string | undefined;
/** One for all folders of a test file. Deleted at the very end: Windows refuses it while a server that the tests started runs there. */
function rootFolder(): string {
  if (root === undefined) {
    // Without links on the way, such as /var on a Mac: the command sees its folder like that
    const made = realpathSync.native(mkdtempSync(join(tmpdir(), "apiward-test-")));
    process.once("exit", () => rmSync(made, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
    root = made;
  }
  return root;
}
let count = 0;

export function folder(files: Readonly<Record<string, unknown>> = {}, env: Readonly<Record<string, string>> = {}): Folder {
  const dir = join(rootFolder(), `p${++count}`);
  mkdirSync(dir);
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
