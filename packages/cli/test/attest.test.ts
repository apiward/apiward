import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ManifestProblem, parseManifest, policyDigest, sha256, type Manifest } from "../src/attest/manifest.ts";
import type { Verified } from "../src/attest/verify.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const all = mkdtempSync(join(tmpdir(), "apiward-attest-"));
after(() => rmSync(all, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const SPEC = (more = "") => `openapi: 3.1.0
info: { title: Secret project, version: 1.4.0 }
paths:
  /orders:
    get:
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: schemas/order.yaml } } } }
${more}`;
const FILES = {
  ".apiward.yaml": "extends: []\napis:\n  orders: { entry: openapi.yaml }\n",
  "openapi.yaml": SPEC(),
  "schemas/order.yaml": "type: object\nproperties: { id: { type: string } }\n",
};

let count = 0;
class Project {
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
    return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: this.dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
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

describe("apiward attest", () => {
  it("has the hash of each file, the rules, the commit and what was found, and nothing of what the files say", () => {
    const p = new Project();
    const commit = p.commit();
    const r = p.run(["attest", "--base", "HEAD", "--context", "ci"]);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.err, "");
    const m = JSON.parse(r.out) as Manifest;
    const files = [".apiward.yaml", "openapi.yaml", "schemas/order.yaml"].map((path) => ({ path, sha256: sha256(readFileSync(join(p.dir, path))) }));
    const none = { breaking: 0, risky: 0, safe: 0, accepted: 0 };
    assert.deepEqual(m, {
      manifestVersion: 1, apiward: m.apiward, source: { commit }, base: { commit },
      policy: { digest: policyDigest(m.policy), context: "ci", config: ".apiward.yaml", files: files.slice(0, 1), packs: [] },
      apis: [{ id: "orders", version: "1.4.0", format: "openapi", specification: "3.1.0", entry: "openapi.yaml", files: files.slice(1), check: { errors: 0, warnings: 0, infos: 0, accepted: 0 }, diff: none }],
    });
    assert.doesNotMatch(r.out, /Secret project|\/orders/);
    assert.equal(p.run(["attest", "--base", "HEAD", "--context", "ci"]).out, r.out, "the same again");
  });

  it("writes nothing when a rule, a breaking change or the input fails, and says why", () => {
    const p = new Project();
    p.commit();
    p.put("schemas/order.yaml", "type: object\nproperties: { id: { type: integer } }\n");
    const breaking = p.run(["attest", "--base", "HEAD", "--output", "m.json"]);
    assert.equal(breaking.status, 2);
    assert.match(breaking.err, /orders has 1 breaking change: apiward diff --base HEAD lists them\nNothing was attested/);
    p.put("schemas/order.yaml", "type: objekt\n");
    const wrong = p.run(["attest", "--output", "m.json"]);
    assert.equal(wrong.status, 1);
    assert.match(wrong.err, /orders doesn't pass: apiward check --context dev says why/);
    rmSync(join(p.dir, "openapi.yaml"));
    const gone = p.run(["attest", "--output", "m.json"]);
    assert.equal(gone.status, 3);
    assert.match(gone.err, /orders can't be checked/);
    for (const r of [breaking, wrong, gone]) assert.equal(r.out, "");
    assert.throws(() => readFileSync(join(p.dir, "m.json")));
  });

  it("counts what a waiver accepts, new and removed APIs, and has the waivers and baselines among the rules", () => {
    const p = new Project({ ".apiward.yaml": "extends: []\napis:\n  orders: { entry: openapi.yaml }\n  old: { entry: old.yaml, status: retired }\n", "old.yaml": "openapi: 3.1.0\ninfo: { title: Old, version: '1' }\npaths: { /x: { get: { responses: { '200': { description: ok } } } } }\n" });
    p.commit();
    p.put(".apiward.yaml", "extends: []\napis:\n  orders: { entry: openapi.yaml }\n  fresh: { entry: fresh.yaml }\n");
    p.put("fresh.yaml", "openapi: 3.1.0\ninfo: { title: New, version: '1' }\npaths: {}\n");
    p.put("schemas/order.yaml", "type: object\nproperties: { id: { type: integer } }\n");
    const said = p.run(["diff", "--base", "HEAD"]).out;
    const line = /to accept: (- \{.*\})/.exec(said)?.[1] ?? assert.fail(said);
    p.put(".apiward/waivers.yaml", line.replace("…", "nobody uses it") + "\n");
    const m = p.attest("--base", "HEAD");
    assert.deepEqual(m.apis.map((a) => a.diff), [{ breaking: 1, risky: 0, safe: 0, accepted: 1 }, "new"]);
    assert.deepEqual(m.removed?.map((r) => r.id), ["old"]);
    assert.deepEqual(m.policy.files.map((f) => f.path), [".apiward.yaml", ".apiward/waivers.yaml"]);
    assert.deepEqual(m.source, { commit: p.git("rev-parse", "HEAD"), modified: true });
    assert.doesNotMatch(JSON.stringify(m), /nobody uses it/);
  });

  it("has another digest for other rules, also for those of a pack in a folder or from npm", () => {
    const rule = (severity: string) => `rules:\n  acme/tag: { given: "$.info", severity: ${severity}, message: x, then: { field: title, function: truthy } }\n`;
    const p = new Project({
      ".apiward.yaml": 'extends: [./rules, "npm:@acme/rules@^1"]\napis:\n  orders: { entry: openapi.yaml }\n',
      "rules/apiward-pack.yaml": "name: acme\nversion: 1.0.0\nrules:\n  acme/here: { given: \"$.info\", severity: warn, message: x, then: { field: title, function: truthy } }\n",
      "node_modules/@acme/rules/package.json": '{ "name": "@acme/rules", "version": "1.2.0" }',
      "node_modules/@acme/rules/apiward-pack.yaml": `name: "@acme/rules"\nversion: 1.2.0\n${rule("warn")}`,
    });
    const m = p.attest();
    assert.deepEqual(m.policy.files.map((f) => f.path), [".apiward.yaml", "rules/apiward-pack.yaml"]);
    assert.deepEqual(m.policy.packs.map((x) => `${x.name} ${x.version}`), ["@acme/rules 1.2.0", "acme 1.0.0"]);
    assert.throws(() => readFileSync(join(p.dir, "apiward.lock")), "it changes no file");
    p.put("node_modules/@acme/rules/apiward-pack.yaml", `name: "@acme/rules"\nversion: 1.2.0\n${rule("info")}`);
    assert.notEqual(p.attest().policy.digest, m.policy.digest);
    p.put("node_modules/@acme/rules/apiward-pack.yaml", `name: "@acme/rules"\nversion: 1.2.0\n${rule("warn")}`);
    assert.equal(p.attest().policy.digest, m.policy.digest);
    assert.notEqual(p.attest("--context", "ci").policy.digest, m.policy.digest);
  });

  it("says that nobody knows what is on other servers, also if the project turned that rule off", () => {
    const remote = SPEC("  /far: { get: { responses: { '200': { $ref: 'https://x.example/r.yaml#/R' } } } }\n");
    for (const rules of ["", "rules: { apiward/remote-ref-unchecked: off }\n"]) {
      const p = new Project({ "openapi.yaml": remote, ".apiward.yaml": `${FILES[".apiward.yaml"]}${rules}` });
      const m = p.attest();
      assert.equal(m.apis[0]?.remoteReferences, 1);
      assert.equal(m.apis[0]?.check.infos, rules === "" ? 1 : 0);
      p.put("m.json", JSON.stringify(m));
      assert.match(p.run(["attest", "verify", "m.json"]).out, /refers to other servers/);
    }
  });

  it("follows the gate: what isn't mandatory doesn't stop it, and requireBase needs a base", () => {
    const gate = (more: string) => `extends: []\ngate: { mandatory: [${more}] }\napis:\n  orders: { entry: openapi.yaml }\n`;
    const p = new Project({ ".apiward.yaml": gate("traffic/status-documented, acme/x") + "rules:\n  acme/x: { given: \"$.info\", severity: warn, message: x, then: { field: title, function: truthy } }\n", "schemas/order.yaml": "type: objekt\n" });
    const m = p.attest();
    assert.equal(m.apis[0]?.check.errors, 1);
    assert.deepEqual(m.apis[0]?.notChecked, ["traffic/status-documented"]);
    p.put(".apiward.yaml", gate("breaking-changes").replace("] }", "], requireBase: true }"));
    const r = p.run(["attest"]);
    assert.equal(r.status, 3);
    assert.match(r.err, /requireBase for orders/);
  });

  it("starts paths at the folder that has all files", () => {
    const p = new Project({ "config/.apiward.yaml": "extends: []\napis:\n  orders: { entry: ../openapi.yaml }\n" });
    p.commit();
    const r = p.run(["attest", "--config", "config"]);
    const m = JSON.parse(r.out) as Manifest;
    assert.deepEqual([m.policy.config, m.apis[0]?.entry, m.source?.modified], ["config/.apiward.yaml", "openapi.yaml", undefined]);
    assert.equal(p.verify(m, ".", "--policy").status, 0);
  });
});

describe("apiward attest verify", () => {
  it("finds changed and missing files, and needs neither config nor git", () => {
    const p = new Project();
    const m = p.attest();
    const release = new Project();
    rmSync(join(release.dir, ".apiward.yaml"));
    assert.deepEqual(release.verify(m).result, { version: 1, ok: true, apis: [{ id: "orders", version: "1.4.0", same: 2, changed: [], missing: [], added: [] }] });
    const rules = release.verify(m, "--policy");
    assert.equal(rules.status, 1);
    assert.deepEqual(rules.result.policy?.missing, [".apiward.yaml"]);
    release.put("openapi.yaml", FILES["openapi.yaml"].replaceAll("\n", "\r\n"));
    rmSync(join(release.dir, "schemas/order.yaml"));
    const { status, result } = release.verify(m);
    assert.equal(status, 1);
    assert.deepEqual([result.apis[0]?.changed, result.apis[0]?.missing], [["openapi.yaml"], ["schemas/order.yaml"]]);
    cpSync(p.dir, join(release.dir, "sub"), { recursive: true });
    assert.equal(release.verify(m, "sub").status, 0);
  });

  it("finds a GraphQL file that was added, although every other one is the same", () => {
    const p = new Project({ ".apiward.yaml": "extends: []\napis:\n  shop: { files: ['schema/*.graphql'] }\n", "schema/a.graphql": "type Query { a: Int }\n" });
    const m = p.attest();
    assert.deepEqual(m.apis[0]?.patterns, ["schema/*.graphql"]);
    assert.equal(p.verify(m).status, 0);
    p.put("schema/b.graphql", "extend type Query { b: Int }\n");
    const { status, result } = p.verify(m);
    assert.equal(status, 1);
    assert.deepEqual(result.apis[0]?.added, ["schema/b.graphql"]);
  });

  it("finds a file that was missing when it was attested and a baseline accepted that", () => {
    const p = new Project();
    rmSync(join(p.dir, "schemas/order.yaml"));
    assert.equal(p.run(["baseline"]).status, 0);
    const m = p.attest();
    assert.deepEqual(m.apis[0]?.absent, ["schemas/order.yaml"]);
    assert.equal(m.apis[0]?.check.accepted, 1);
    assert.equal(p.verify(m).status, 0);
    p.put("schemas/order.yaml", FILES["schemas/order.yaml"]);
    assert.deepEqual(p.verify(m).result.apis[0]?.added, ["schemas/order.yaml"]);
  });

  it("refuses what isn't a manifest, and paths that lead out of the folder", () => {
    const m = new Project().attest();
    const [api] = m.apis;
    if (api === undefined) assert.fail();
    const refuse = (what: unknown, why: RegExp) => assert.throws(() => parseManifest(typeof what === "string" ? what : JSON.stringify(what), "m.json"), (err: Error) => err instanceof ManifestProblem && why.test(err.message), String(why));
    parseManifest(JSON.stringify({ ...m, later: 1 }), "m.json");
    refuse("", /not valid JSON/);
    refuse("null", /not a manifest/);
    refuse({ ...m, manifestVersion: 2 }, /newer Apiward/);
    refuse({ ...m, apis: [] }, /line 1, \/apis/);
    refuse({ ...m, apis: [api, api] }, /orders twice/);
    refuse({ ...m, policy: { ...m.policy, context: "other" } }, /policy.digest/);
    refuse({ ...m, apis: [{ ...api, entry: "other.yaml" }] }, /which file orders starts with/);
    refuse({ ...m, apis: [{ ...api, id: "a\u001b[31m" }] }, /not a manifest/);
    for (const path of ["../x", "/etc/passwd", "C:/x", "a\\..\\x", "a//x", "a/../../x", ".", ""]) refuse({ ...m, apis: [{ ...api, files: [...api.files, { path, sha256: "0".repeat(64) }] }] }, /leads out|not a manifest/);
    for (const pattern of ["/**", "C:/x", "a/*/../../../**", "{a,../..}/*", "a\\*"]) refuse({ ...m, apis: [{ ...api, entry: undefined, patterns: [pattern] }] }, /can lead out/);
    const p = new Project();
    const { status, err } = p.verify({ ...m, apis: [{ ...api, entry: undefined, patterns: ["../*.yaml"] }] } as unknown as Manifest);
    assert.equal(status, 3);
    assert.match(err, /leads out of the folder/);
  });

  it("takes one API, and says which there are", () => {
    const p = new Project();
    const m = p.attest();
    assert.equal(p.verify(m, "--api", "orders").status, 0);
    const { status, err } = p.verify(m, "--api", "oders");
    assert.equal(status, 3);
    assert.match(err, /no API oders; it has orders/);
  });
});
