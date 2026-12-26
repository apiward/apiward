import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadPackManifest, parseNpmRef } from "@apiward/engine";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
let dir = "";
const run = (...args: string[]) =>
  spawnSync(process.execPath, [main, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const spec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "t", version: "1" },
  paths: { "/petOwners": { get: { responses: { "200": { description: "ok" } } } } },
});
const NPM = "node_modules/@acme/standards";

describe("rule packs (extends: local paths and npm, apiward.lock)", () => {
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "apiward-packs-"));
    write("openapi.json", spec);
    write(`${NPM}/package.json`, '{ "name": "@acme/standards", "version": "2.1.0" }\n');
    write(`${NPM}/apiward-pack.yaml`, 'name: "@acme/standards"\nversion: 2.1.0\napiward: ">=0.1"\nrules: rules/*.yaml\n');
    write(
      `${NPM}/rules/naming.yaml`,
      `rules:
  acme/kebab-paths:
    severity: warn
    message: "{{property}} should be kebab-case"
    given: $.paths[*]~
    then: { function: pattern, match: "^(/[a-z0-9-]+)+$" }
`,
    );
    write("team/apiward-pack.yaml", 'name: team\nversion: 1.0.0\nextends: ["npm:@acme/standards@^2"]\nrules:\n  team/info-description:\n    message: "info needs a description"\n    given: $.info\n    then: { field: description, function: truthy }\n');
    write(".apiward.yaml", "extends: [./team]\napis:\n  pets: { entry: openapi.json }\nrules:\n  acme/kebab-paths: error\n");
  });
  after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

  it("runs rules from a local pack and the npm pack it extends; project overrides win; lock is written", () => {
    const r = run("check");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /error +\/petOwners should be kebab-case +acme\/kebab-paths/);
    assert.match(r.stdout, /info needs a description +team\/info-description/);
    assert.match(r.stderr, /wrote apiward\.lock/);
  });

  it("fails when a locked npm pack changes, until apiward lock", () => {
    appendFileSync(join(dir, NPM, "rules/naming.yaml"), "# changed\n");
    const r = run("check");
    assert.equal(r.status, 3);
    assert.match(r.stderr, /@acme\/standards changed since apiward\.lock was written/);
    assert.equal(run("lock").status, 0);
    assert.equal(run("check").status, 1);
  });

  it("pins the folders and rulesets that an npm pack extends, also what those extend", () => {
    const rules = (severity: string) => `rules:\n  a/x: { given: "$.info", severity: ${severity}, message: x, then: { field: title, function: truthy } }\n`;
    const npm = "node_modules/nested";
    const runsModules = Number(process.versions.node.split(".")[0]) >= 26;
    write(`${npm}/package.json`, '{ "name": "nested", "version": "1.0.0" }');
    write(`${npm}/apiward-pack.yaml`, "name: nested\nversion: 1.0.0\nextends: [./a, ./style.yaml]\n" + (runsModules ? "rules:\n  nested/m: { module: './own/m%201.js#v1' }\n" : ""));
    const module = (body: string) => `export default { id: "nested/m", why: "x", message: "x", given: { type: "Info" }, check: () => { ${body} } };\n`;
    write(`${npm}/own/m 1.js`, module(""));
    write(`${npm}/a/apiward-pack.yaml`, "name: a\nversion: 1.0.0\nextends: [../b/apiward-pack.yaml]\n");
    write(`${npm}/b/apiward-pack.yaml`, `name: b\nversion: 1.0.0\n${rules("warn")}`);
    const style = (severity: string) => `rules:\n  title: { given: "$.info", severity: ${severity}, then: { field: title, function: truthy } }\n`;
    write(`${npm}/style.yaml`, style("warn"));
    write("nested/openapi.json", spec);
    write("nested/.apiward.yaml", 'extends: ["npm:nested@^1"]\napis:\n  pets: { entry: openapi.json }\n');
    const check = () => run("check", "--config", "nested");
    assert.match(check().stderr, /wrote apiward\.lock/);
    assert.equal(check().status, 0);
    for (const [file, was, now] of [["b/apiward-pack.yaml", rules("warn"), rules("off")], ["style.yaml", style("warn"), style("off")], ...(runsModules ? [["own/m 1.js", module(""), module("return;")] as const] : [])] as const) {
      const text = file !== "b/apiward-pack.yaml" ? [was, now] : [was, now].map((r) => `name: b\nversion: 1.0.0\n${r}`);
      write(`${npm}/${file}`, text[1] as string);
      const r = check();
      assert.equal(r.status, 3, file);
      assert.match(r.stderr, /nested changed since apiward\.lock was written \(locked 1\.0\.0, installed 1\.0\.0 with different content\)/);
      write(`${npm}/${file}`, text[0] as string);
      assert.equal(check().status, 0, file);
    }
    // As an older Apiward wrote it: only of the pack's own files. It can still read a new one, which has the same there
    const before = JSON.parse(readFileSync(join(dir, "nested/apiward.lock"), "utf8")) as { packs: Record<string, { integrity: string }> };
    const own = createHash("sha256").update("apiward-pack.yaml\0").update(readFileSync(join(dir, npm, "apiward-pack.yaml"))).update("\0").digest("base64");
    write("nested/apiward.lock", JSON.stringify({ lockfileVersion: 1, packs: { "npm:nested@^1": { name: "nested", version: "1.0.0", integrity: `sha256-${own}` } } }));
    assert.equal(before.packs["npm:nested@^1"]?.integrity, `sha256-${own}`);
    const old = check();
    assert.equal(old.status, 3);
    assert.match(old.stderr, /doesn't cover those yet, because Apiward before 0\.57 wrote it; run "apiward lock"/);
    assert.equal(run("lock", "--config", "nested").status, 0);
    assert.equal(check().status, 0);
  });

  it("reports version and engine mismatches and unsupported references", () => {
    write(".apiward.yaml", 'extends: ["npm:@acme/standards@^3", "github:acme/x", "npm:@acme/missing"]\napis:\n  pets: { entry: openapi.json }\n');
    const r = run("check");
    assert.equal(r.status, 3);
    assert.match(r.stderr, /@acme\/standards@2\.1\.0 is installed, but the config asks for \^3/);
    assert.match(r.stderr, /git and URL packs come after v1\.0/);
    assert.match(r.stderr, /pack @acme\/missing is not installed; run: npm install --save-dev @acme\/missing/);

    write(".apiward.yaml", 'apiward: ">=9"\napis:\n  pets: { entry: openapi.json }\n');
    assert.match(run("check").stderr, /this project needs Apiward >=9/);
  });

  it("detects extends cycles", () => {
    write("a/apiward-pack.yaml", "name: a\nversion: 1.0.0\nextends: [../b]\n");
    write("b/apiward-pack.yaml", "name: b\nversion: 1.0.0\nextends: [../a]\n");
    write(".apiward.yaml", "extends: [./a]\napis:\n  pets: { entry: openapi.json }\n");
    const r = run("check");
    assert.equal(r.status, 3);
    assert.match(r.stderr, /packs extend each other in a cycle: a → b → a/);
  });
});

describe("pack manifests", () => {
  it("validates name, version and engine range", () => {
    assert.ok(loadPackManifest("name: ok\nversion: 1.0.0\n", "file:///p/apiward-pack.yaml").manifest);
    const bad = loadPackManifest("name: Bad Name\nversion: one\napiward: '>=banana'\n", "file:///p/apiward-pack.yaml");
    assert.equal(bad.manifest, undefined);
    assert.ok(bad.errors.length > 0);
    assert.match(loadPackManifest("name: ok\nversion: one\n", "file:///p.yaml").errors[0]?.message ?? "", /not a semver version/);
  });

  it("parses npm references", () => {
    assert.deepEqual(parseNpmRef("npm:@acme/rules@^2"), { name: "@acme/rules", range: "^2" });
    assert.deepEqual(parseNpmRef("npm:rules"), { name: "rules", range: "*" });
    assert.equal(parseNpmRef("./rules"), undefined);
  });
});
