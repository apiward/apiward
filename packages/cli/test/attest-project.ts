/** A project in a folder of its own, for the tests of `apiward attest`. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import type { Manifest } from "../src/attest/manifest.ts";
import type { Verified } from "../src/attest/verify.ts";
import { program } from "../src/programs.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
// Without links on the way, such as /var on a Mac: the command sees its folder like that
const all = realpathSync.native(mkdtempSync(join(tmpdir(), "apiward-attest-")));
after(() => rmSync(all, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

export const SPEC = (more = "") => `openapi: 3.1.0
info: { title: Secret project, version: 1.4.0 }
paths:
  /orders:
    get:
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: schemas/order.yaml } } } }
${more}`;
export const FILES = {
  ".apiward.yaml": "extends: []\napis:\n  orders: { entry: openapi.yaml }\n",
  "openapi.yaml": SPEC(),
  "schemas/order.yaml": "type: object\nproperties: { id: { type: string } }\n",
};

let count = 0;
export class Project {
  readonly dir = join(all, `p${++count}`);
  constructor(files: Record<string, string> = {}) {
    mkdirSync(this.dir);
    for (const [name, text] of Object.entries({ ...FILES, ...files })) this.put(name, text);
  }
  put(name: string, text: string): void {
    mkdirSync(dirname(join(this.dir, name)), { recursive: true });
    writeFileSync(join(this.dir, name), text);
  }
  git(...args: string[]): string {
    return execFileSync(program("git"), ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: this.dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  }
  commit(): string {
    this.git("init", "-q");
    this.git("add", "-A");
    this.git("commit", "-q", "-m", "x");
    return this.git("rev-parse", "HEAD");
  }
  run(args: readonly string[], cwd = this.dir) {
    const r = spawnSync(process.execPath, [MAIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1", APIWARD_TODAY: "2026-12-26" } });
    return { status: r.status, out: r.stdout, err: r.stderr };
  }
  attest(...args: string[]): Manifest {
    const r = this.run(["attest", ...args]);
    assert.equal(r.status, 0, r.err);
    return JSON.parse(r.out) as Manifest;
  }
  /** Writes a manifest and gives what `attest verify` makes of a folder. */
  verify(manifest: Manifest, ...args: string[]): { status: number | null; result: Verified; err: string } {
    this.put("m.json", JSON.stringify(manifest));
    const r = this.run(["attest", "verify", "m.json", ...args, "--format", "json"]);
    return { status: r.status, result: (r.out === "" ? undefined : JSON.parse(r.out)) as Verified, err: r.err };
  }
}
