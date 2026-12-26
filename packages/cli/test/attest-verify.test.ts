import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ManifestProblem, parseManifest, type Manifest } from "../src/attest/manifest.ts";
import { FILES, Project } from "./attest-project.ts";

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
    assert.equal(p.verify(m, "--policy").status, 0);
    p.put(".apiward/waivers.yaml", "[]\n");
    assert.deepEqual(p.verify(m, "--policy").result.policy?.added, [".apiward/waivers.yaml"]);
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

  it("has no other files after attesting: a link to nothing, a folder that can't be read, another case", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
    const p = new Project({ ".apiward.yaml": "extends: []\napis:\n  shop: { files: ['**/*.graphql'] }\n", "schema/a.graphql": "type Query { a: Int }\n" });
    symlinkSync("gone.graphql", join(p.dir, "schema/b.graphql"));
    mkdirSync(join(p.dir, "data"), { mode: 0 });
    const [baseline, m] = [p.run(["baseline"]).status, p.attest()];
    p.put("schema/Old.GRAPHQL", "x");
    const { status, result, err } = p.verify(m);
    chmodSync(join(p.dir, "data"), 0o700);
    assert.equal(baseline, 0);
    assert.deepEqual([m.apis[0]?.files.map((f) => f.path), m.apis[0]?.absent], [["schema/a.graphql"], ["schema/b.graphql"]]);
    assert.equal(status, 0, JSON.stringify(result) + err);
    p.put("schema/gone.graphql", "type A { a: Int }\n");
    assert.deepEqual(p.verify(m).result.apis[0]?.added, ["schema/b.graphql", "schema/gone.graphql"]);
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
    for (const pattern of ["/**", "C:/x", "a/*/../../../**", "{a,../..}/*", "a\\*", "{a,b}".repeat(12), "{1..99999999}", "+(a|b)", "{a", "a}", "a/{.,x}{.,x}/*", "{a,.}./x{.,}/b", "[[:alpha:]]"]) refuse({ ...m, apis: [{ ...api, entry: undefined, patterns: [pattern] }] }, /pattern that can't be used/);
    const twice = JSON.stringify(m).replace('{"manifestVersion"', '{"\\u001b[2J":1,"\\u001b[2J":1,"manifestVersion"');
    assert.throws(() => parseManifest(twice, "m.json"), (err: Error) => !err.message.includes("\u001b"));
    const p = new Project();
    const { status, err } = p.verify({ ...m, apis: [{ ...api, entry: undefined, patterns: ["../*.yaml"] }] } as unknown as Manifest);
    assert.equal(status, 3);
    assert.match(err, /leads out of the folder/);
    // Patterns are only compared with what is in the folder, whatever their braces make of them
    const { result } = p.verify({ ...m, apis: [{ ...api, entry: undefined, patterns: ["{/etc,x}/*"] }] } as unknown as Manifest);
    assert.deepEqual(result.apis[0]?.added, []);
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
