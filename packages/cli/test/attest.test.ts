import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { Seen } from "../src/attest/index.ts";
import { policyDigest, sha256, type Manifest } from "../src/attest/manifest.ts";
import { filesMatching, patternProblem } from "../src/attest/patterns.ts";
import { GitRevisionHost } from "../src/diff.ts";
import { expandGlobs } from "../src/project.ts";
import { FILES, Project, SPEC } from "./attest-project.ts";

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
      policy: { digest: policyDigest(m.policy), context: "ci", config: ".apiward.yaml", files: files.slice(0, 1), absent: [".apiward/baselines/orders.json", ".apiward/waivers.yaml", "apiward.lock"], packs: [] },
      apis: [{ id: "orders", version: "1.4.0", format: "openapi", specification: "3.1.0", entry: "openapi.yaml", files: files.slice(1), check: { errors: 0, warnings: 0, infos: 0, accepted: 0 }, diff: none }],
    });
    assert.doesNotMatch(r.out, /Secret project|"\/orders/);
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
    const more = (severity: string) => `name: more\nversion: 1.0.0\nrules:\n  more/x: { given: "$.info", severity: ${severity}, message: x, then: { field: title, function: truthy } }\n`;
    const p = new Project({
      ".apiward.yaml": 'extends: [./rules, "npm:@acme/rules@^1"]\napis:\n  orders: { entry: openapi.yaml }\n',
      "rules/apiward-pack.yaml": "name: acme\nversion: 1.0.0\nrules:\n  acme/here: { given: \"$.info\", severity: warn, message: x, then: { field: title, function: truthy } }\n",
      "node_modules/@acme/rules/package.json": '{ "name": "@acme/rules", "version": "1.2.0" }',
      "node_modules/@acme/rules/apiward-pack.yaml": `name: "@acme/rules"\nversion: 1.2.0\nextends: [./more]\n${rule("warn")}`,
      "node_modules/@acme/rules/more/apiward-pack.yaml": more("warn"),
    });
    const m = p.attest();
    assert.deepEqual(m.policy.files.map((f) => f.path), [".apiward.yaml", "rules/apiward-pack.yaml"]);
    assert.deepEqual(m.policy.packs.map((x) => `${x.name} ${x.version}`), ["@acme/rules 1.2.0", "acme 1.0.0", "more 1.0.0"]);
    assert.throws(() => readFileSync(join(p.dir, "apiward.lock")), "it changes no file");
    p.put("node_modules/@acme/rules/apiward-pack.yaml", `name: "@acme/rules"\nversion: 1.2.0\nextends: [./more]\n${rule("info")}`);
    assert.notEqual(p.attest().policy.digest, m.policy.digest);
    p.put("node_modules/@acme/rules/apiward-pack.yaml", `name: "@acme/rules"\nversion: 1.2.0\nextends: [./more]\n${rule("warn")}`);
    p.put("node_modules/@acme/rules/more/apiward-pack.yaml", more("off"));
    const other = p.attest().policy;
    assert.notEqual(other.packs[0]?.referenced, m.policy.packs[0]?.referenced);
    assert.notEqual(other.digest, m.policy.digest);
    p.put("node_modules/@acme/rules/more/apiward-pack.yaml", more("warn"));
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

  it("says that breaking changes weren't looked for, if the gate asks for them and there is no base", () => {
    const p = new Project({ ".apiward.yaml": `gate: { mandatory: [breaking-changes] }\n${FILES[".apiward.yaml"]}` });
    p.commit();
    const r = p.run(["attest"]);
    assert.deepEqual((JSON.parse(r.out) as Manifest).apis[0]?.notChecked, ["breaking-changes"]);
    assert.match(r.err, /breaking changes need --base/);
    assert.equal(p.attest("--base", "HEAD").apis[0]?.notChecked, undefined);
  });

  it("doesn't take an API for new whose file git ignores", () => {
    const p = new Project({ ".gitignore": "openapi.yaml\n" });
    p.commit();
    const r = p.run(["attest", "--base", "HEAD"]);
    assert.equal(r.status, 3);
    assert.match(r.err, /orders can't be compared: git ignores its files/);
  });

  it("doesn't count a waiver for a risky change as one for a breaking change", () => {
    const p = new Project({ ".apiward.yaml": `gate: { mandatory: [specification] }\n${FILES[".apiward.yaml"]}`, "schemas/order.yaml": "type: object\nrequired: [id]\nproperties: { id: { type: string }, state: { enum: [a] } }\n" });
    p.commit();
    p.put("schemas/order.yaml", "type: object\nproperties: { id: { type: string }, state: { enum: [a, b] } }\n");
    const { changes } = (JSON.parse(p.run(["diff", "--base", "HEAD", "--format", "json"]).out) as { apis: { result: { changes: { class: string; kind: string; subject: string }[] } }[] }).apis[0]?.result ?? assert.fail();
    const risky = changes.find((c) => c.class === "risky") ?? assert.fail(JSON.stringify(changes));
    p.put(".apiward/waivers.yaml", `- { change: ${risky.kind}, api: orders, subject: ${JSON.stringify(risky.subject)}, reason: x }\n`);
    assert.deepEqual(p.attest("--base", "HEAD").apis[0]?.diff, { breaking: 1, risky: 1, safe: 0, accepted: 0 });
  });

  it("stops at a file that can't be read, also if a waiver accepts that", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
    const p = new Project();
    p.put(".apiward/waivers.yaml", "- { rule: openapi/file-unreadable, reason: x }\n- { rule: oas3.1/ref-resolvable, reason: x }\n");
    chmodSync(join(p.dir, "schemas/order.yaml"), 0);
    const r = p.run(["attest"]);
    assert.equal(r.status, 3);
    assert.match(r.err, /permission denied/);
  });

  it("takes files behind links and in submodules as they are in git", { skip: process.platform === "win32" }, () => {
    const p = new Project({ "common/order.yaml": FILES["schemas/order.yaml"] });
    rmSync(join(p.dir, "schemas"), { recursive: true });
    symlinkSync("common", join(p.dir, "schemas"));
    const other = new Project({ "far.yaml": "type: string\n" });
    other.commit();
    p.git("init", "-q");
    p.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", other.dir, "sub");
    p.put("openapi.yaml", SPEC("components: { schemas: { Far: { $ref: sub/far.yaml } } }\n"));
    p.commit();
    assert.equal(p.attest().source?.modified, undefined);
    writeFileSync(join(p.dir, "sub/far.yaml"), "type: string \n");
    assert.equal(p.attest().source?.modified, true);
    p.put("sub/far.yaml", "type: string\n");
    assert.equal(p.attest().source?.modified, undefined);
    rmSync(join(p.dir, "schemas"));
    symlinkSync("./common", join(p.dir, "schemas"));
    assert.equal(p.attest().source?.modified, true, "another link to the same files");
  });

  it("writes absolute patterns, versions on two lines and files with a query so that they can be verified", () => {
    const p = new Project({ "schema/a.graphql": "type Query { a: Int }\n" });
    p.put(".apiward.yaml", `extends: []\napis:\n  orders: { entry: openapi.yaml }\n  shop: { files: [${JSON.stringify(`${p.dir.replaceAll("\\", "/")}/schema/*.graphql`)}] }\n`);
    p.put("openapi.yaml", SPEC("components: { schemas: { A: { $ref: 'schemas/order.yaml?v=2' } } }\n").replace("version: 1.4.0 }", 'version: "1.4.0\\n" }'));
    const m = p.attest();
    assert.deepEqual([m.apis[0]?.version, m.apis[0]?.files.length, m.apis[1]?.patterns], ["1.4.0", 2, ["schema/*.graphql"]]);
    assert.equal(p.verify(m).status, 0);
  });

  it("has the same digest for the same rules, wherever the files of the descriptions are", () => {
    const p = new Project();
    const inner = { "api/.apiward.yaml": FILES[".apiward.yaml"], "api/openapi.yaml": SPEC(), "api/schemas/order.yaml": FILES["schemas/order.yaml"] };
    for (const [name, text] of Object.entries(inner)) p.put(name, text);
    const digest = () => (JSON.parse(p.run(["attest", "--config", "api"]).out) as Manifest).policy;
    const before = digest();
    p.put("api/openapi.yaml", SPEC("components: { schemas: { A: { $ref: ../schemas/order.yaml } } }\n"));
    const after = digest();
    assert.deepEqual([before.config, after.config, after.digest], [".apiward.yaml", "api/.apiward.yaml", before.digest]);
  });

  it("starts paths at the folder that has all files", () => {
    const p = new Project({ "config/.apiward.yaml": "extends: []\napis:\n  orders: { entry: ../openapi.yaml }\n" });
    p.commit();
    const r = p.run(["attest", "--config", "config"]);
    const m = JSON.parse(r.out) as Manifest;
    assert.deepEqual([m.policy.config, m.apis[0]?.entry, m.source?.modified], ["config/.apiward.yaml", "openapi.yaml", undefined]);
    assert.equal(p.verify(m, ".", "--policy").status, 0);
  });

  it("compares with what is behind links and in submodules at the base", { skip: process.platform === "win32" }, () => {
    const changed = "type: object\nproperties: { id: { type: integer } }\n";
    const p = new Project({ "common/order.yaml": FILES["schemas/order.yaml"] });
    rmSync(join(p.dir, "schemas"), { recursive: true });
    symlinkSync("common", join(p.dir, "schemas"));
    p.commit();
    p.put("common/order.yaml", changed);
    assert.equal(p.run(["attest", "--base", "HEAD"]).status, 2, "a link to a folder");
    rmSync(join(p.dir, "schemas"));
    p.put("schemas/x", "");
    symlinkSync("../common/order.yaml", join(p.dir, "schemas/order.yaml"));
    p.commit();
    p.put("common/order.yaml", FILES["schemas/order.yaml"]);
    assert.equal(p.run(["attest", "--base", "HEAD"]).status, 2, "a link to a file");

    const other = new Project({ "order.yaml": FILES["schemas/order.yaml"] });
    other.commit();
    const q = new Project({ "openapi.yaml": SPEC().replace("schemas/order.yaml", "sub/order.yaml") });
    q.git("init", "-q");
    q.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", other.dir, "sub");
    q.commit();
    q.put("sub/order.yaml", changed);
    assert.equal(q.run(["attest", "--base", "HEAD"]).status, 2, "a submodule");

    // As after a shallow fetch: the earlier commit isn't there
    const gone = "1234567".padEnd(40, "0");
    q.git("update-index", "--cacheinfo", `160000,${gone},sub`);
    q.git("commit", "-qm", "gone");
    const r = q.run(["attest", "--base", "HEAD"]);
    assert.equal(r.status, 3);
    assert.match(r.err, /sub\/order\.yaml is in the submodule sub, whose commit 1234567 isn't fetched here/);
  });

  it("stops if the earlier version refers to a file outside of the repository", () => {
    const p = new Project({ "api/.apiward.yaml": FILES[".apiward.yaml"], "api/openapi.yaml": SPEC().replace("schemas/order.yaml", "../order.yaml"), "order.yaml": FILES["schemas/order.yaml"] });
    for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "first"]]) p.git("-C", "api", ...args);
    const r = p.run(["diff", "--base", "HEAD"], join(p.dir, "api"));
    assert.equal(r.status, 3, r.out + r.err);
    assert.match(r.out + r.err, /order\.yaml is outside of the git repository/);
  });

  it("stops if git ignores a file that the earlier version refers to", () => {
    const p = new Project({ ".gitignore": "schemas\n" });
    p.commit();
    const r = p.run(["attest", "--base", "HEAD"]);
    assert.equal(r.status, 3);
    assert.match(r.err, /orders can't be compared: schemas\/order\.yaml is ignored by git/);
  });

  it("says modified for a file that was deleted and not committed", () => {
    const p = new Project({ ".apiward.yaml": "extends: []\napis:\n  shop: { files: ['schema/*.graphql'] }\n", ".apiward/waivers.yaml": "[]\n", "schema/a.graphql": "type Query { a: Int }\n", "schema/b.graphql": "type B { b: Int }\n" });
    p.commit();
    assert.equal(p.attest().source?.modified, undefined);
    for (const name of ["schema/b.graphql", ".apiward/waivers.yaml"]) {
      rmSync(join(p.dir, name));
      assert.equal(p.attest().source?.modified, true, name);
      p.git("checkout", "--", name);
    }
  });

  it("says modified for a file that was deleted in a submodule", () => {
    const other = new Project({ "schema/a.graphql": "type Query { a: Int }\n", "schema/b.graphql": "type B { b: Int }\n" });
    other.commit();
    const p = new Project({ ".apiward.yaml": "extends: []\napis:\n  shop: { files: ['sub/schema/*.graphql'] }\n" });
    p.git("init", "-q");
    p.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", other.dir, "sub");
    p.commit();
    assert.equal(p.attest().source?.modified, undefined);
    rmSync(join(p.dir, "sub/schema/b.graphql"));
    assert.equal(p.attest().source?.modified, true);
  });

  it("takes line ends as they were committed, whatever git would store now", () => {
    const p = new Project({ "openapi.yaml": SPEC().replaceAll("\n", "\r\n") });
    p.commit();
    p.git("config", "core.autocrlf", "true");
    assert.equal(p.attest().source?.modified, undefined);
  });

  it("has the files that no rule looks at: those of externalValue, and code samples", () => {
    const p = new Project({ "openapi.yaml": SPEC("components: { examples: { big: { externalValue: examples/order.bin } } }\nx-codeSamples: [{ lang: js, source: { $ref: samples/create.js } }]\n"), "samples/create.js": "x()", "examples/order.bin": "" });
    writeFileSync(join(p.dir, "examples/order.bin"), Uint8Array.of(0xff, 0xfe, 0));
    assert.deepEqual(p.attest().apis[0]?.files.map((f) => f.path), ["examples/order.bin", "openapi.yaml", "samples/create.js", "schemas/order.yaml"]);
  });

  it("says that such a file isn't there, and takes an address that is none for data", () => {
    const p = new Project({ "openapi.yaml": SPEC("components: { examples: { big: { externalValue: examples/order.json } } }\nx-sample: { $ref: 'http://[host]/x' }\n") });
    const m = p.attest();
    assert.deepEqual(m.apis[0]?.absent, ["examples/order.json"]);
    p.put("examples/order.json", "{}");
    assert.deepEqual(p.verify(m).result.apis[0]?.added, ["examples/order.json"]);
  });

  it("doesn't go to the folder of files that are only guessed", () => {
    const p = new Project({ "openapi.yaml": `$self: https://example.com/a/b/c/d/e/openapi.yaml\n${SPEC("components: { schemas: { E: { $ref: 'https://example.com/errors.yaml#/E' } } }\n").replace("3.1.0", "3.2.0")}` });
    assert.equal(p.attest().apis[0]?.entry, "openapi.yaml");
  });
});

describe("what attest reads", () => {
  it("has to stay the same until the end", async () => {
    const p = new Project();
    const uri = pathToFileURL(join(p.dir, "openapi.yaml")).href;
    const seen = new Seen();
    await seen.hostFor(new Map()).readText(uri);
    await seen.hostFor(new Map()).readText(uri);
    seen.verify();
    p.put("openapi.yaml", "other");
    await seen.hostFor(new Map()).readText(uri);
    assert.throws(() => seen.verify(), /openapi\.yaml changed while it was checked; try again/);
  });

  it("is from one commit, also if the branch moves meanwhile", async () => {
    const p = new Project();
    const commit = p.commit();
    const base = new GitRevisionHost("HEAD", p.dir);
    try {
      p.put("schemas/order.yaml", "type: string\n");
      p.commit();
      assert.equal(base.commit, commit);
      assert.equal(await base.readText(pathToFileURL(join(p.dir, "schemas/order.yaml")).href), FILES["schemas/order.yaml"]);
    } finally {
      base.close();
    }
  });

  it("fits the same patterns as the check", async () => {
    const p = new Project();
    for (const name of ["x.g", ".x.g", "X.G", "a/y.g", "a/.h/z.g", ".d/q.g", "b/c/w.g", "b/c/ab.h"]) p.put(name, "");
    const root = `${pathToFileURL(p.dir).href}/`;
    for (const pattern of ["*.g", "**/*.g", "**/*.*", "a/**", "a/**/*.g", "{x,a/y}.g", "[xy].g", "[!x].g", "[a-x].g", "**/c/*.{g,h}", ".*/*.g", "?.g", "./x.g", "**/w*.g", "b/*/*b*.h", "{a,b/{c,d}}/*.g", "a/.h/*.g"]) {
      assert.equal(patternProblem(pattern), undefined, pattern);
      const checked = (await expandGlobs(root, [pattern])).map((uri) => uri.slice(root.length)).filter((path) => path.includes(".")).sort();
      // On a Mac and on Windows, the check doesn't care about upper and lower case
      assert.deepEqual(await filesMatching(p.dir, p.dir, [pattern]), checked.filter((path) => path !== "X.G" || pattern === "**/*.*"), pattern);
    }
  });
});
