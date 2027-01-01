#!/usr/bin/env node
/**
 * Runs the tests: all of them, or for CI a part that the files are split into.
 *
 *   node scripts/test.ts [1/3] [options of node --test]
 *
 * They start the CLI hundreds of times from its sources. With Node's compile cache that takes half the time. Each run
 * has a cache of its own, so that nothing of another version stays.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FILES = ["packages/*/test/**/*.test.ts", "action/test/*.test.ts", "scripts/test/*.test.ts"];
const options = process.argv.slice(2).map((arg) => (/^[1-9]\d*\/[1-9]\d*$/.test(arg) ? `--test-shard=${arg}` : arg));
const wrong = options.find((o) => !o.startsWith("-"));
if (wrong !== undefined) throw new Error(`"${wrong}" is neither a part such as 1/3 nor an option. For single files: node --test ${wrong}`);

const cache = mkdtempSync(join(tmpdir(), "apiward-compiled-"));
try {
  const env = { ...process.env, NODE_COMPILE_CACHE: cache };
  process.exitCode = spawnSync(process.execPath, ["--test", ...options, ...FILES], { cwd: new URL("..", import.meta.url), env, stdio: "inherit" }).status ?? 1;
} finally {
  rmSync(cache, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
