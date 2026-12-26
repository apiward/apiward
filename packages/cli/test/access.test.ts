import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryHost, type ApiAccess } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { accessText, compareAccess } from "../src/access.ts";
import { describeUploads } from "../src/mock/description.ts";
import { describeService } from "../src/serve/description.ts";
import { quick } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-access-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [MAIN, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

const accessOf = async (api: unknown): Promise<ApiAccess> => {
  const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(api) }));
  return openapiPack.access!(graph, openapiPack.version(graph) as string);
};
const responses = { 200: { description: "OK" } };
const SCHEMES = { oauth: { type: "oauth2", flows: {} }, key: { type: "apiKey", in: "header", name: "X-Key" }, cert: { type: "mutualTLS" } };
/** Each path has a GET with this `security`. */
const api = (operations: Record<string, unknown>, security?: unknown, securitySchemes: object = SCHEMES) => ({
  openapi: "3.1.0", info: { title: "A", version: "1" }, ...(security !== undefined ? { security } : {}), components: { securitySchemes },
  paths: Object.fromEntries(Object.entries(operations).map(([path, own]) => [path, { get: { responses, ...(own !== undefined ? { security: own } : {}) } }])),
});
const kinds = ({ operations }: ApiAccess) => Object.fromEntries(operations.map((o) => [o.path, o.access]));

describe("who can call what", () => {
  it("is what an operation says, or else the whole API", async () => {
    const found = await accessOf(api({ "/all": undefined, "/open": [], "/either": [{}, { key: [] }], "/both": [{ oauth: ["write", "admin"], key: [] }, { cert: [] }] }, [{ oauth: ["read"] }]));
    assert.deepEqual(kinds(found), { "/all": "protected", "/open": "public", "/either": "optional", "/both": "protected" });
    assert.deepEqual(found.operations.map((o) => o.inherited), [true, false, false, false]);
    assert.deepEqual(found.operations[3]?.ways, [[{ scheme: "oauth", scopes: ["write", "admin"] }, { scheme: "key", scopes: [] }], [{ scheme: "cert", scopes: [] }]]);
    assert.deepEqual({ ...found.schemes }, { oauth: "OAuth 2", key: 'API key in header "X-Key"', cert: "client certificate" });
    assert.deepEqual(found.problems, []);
  });

  it("differs between nothing said and public", async () => {
    assert.deepEqual(kinds(await accessOf(api({ "/a": undefined, "/b": [] }))), { "/a": "unsaid", "/b": "public" });
    assert.deepEqual(kinds(await accessOf(api({ "/a": undefined }, []))), { "/a": "public" });
  });

  it("never takes a mistake for public", async () => {
    const found = await accessOf({ ...api({ "/a": ["key"], "/b": [{ gone: [] }], "/c": [{ odd: [] }] }, undefined, { odd: { type: "constructor" } }) });
    assert.deepEqual(kinds(found), { "/a": "unsaid", "/b": "protected", "/c": "protected" });
    assert.deepEqual([found.schemes["gone"], found.schemes["odd"]], [null, "constructor"]);
    assert.deepEqual(found.problems.map((p) => p.split(";")[0]), ["a security requirement isn't an object, so it isn't counted", 'there is no security scheme "gone"']);
    const lost = await accessOf({ ...api({}), paths: { "/lost": { $ref: "#/components/pathItems/gone" } } });
    assert.deepEqual([lost.operations, lost.problems], [[], ["the operations of /lost can't be read, so they aren't listed"]]);
  });

  it("is read in Swagger 2.0 too", async () => {
    const found = await accessOf({ swagger: "2.0", info: { title: "A", version: "1" }, securityDefinitions: { login: { type: "basic" } }, security: [{ login: [] }], paths: { "/a": { get: { responses } } } });
    assert.deepEqual([kinds(found), found.schemes["login"]], [{ "/a": "protected" }, "HTTP basic"]);
  });

  it("is listed for each of our own services: only these need no token", async () => {
    for (const doc of [describeService("1.0.0", true), describeUploads("1.0.0", true)]) {
      const { operations, problems } = await accessOf(doc);
      assert.deepEqual(operations.filter((o) => o.access !== "protected").map((o) => `${o.method} ${o.path} ${o.access}`), ["GET /health public", "GET /openapi.json public"]);
      assert.deepEqual(problems, []);
    }
  });
});

describe("changed access", () => {
  const changes = async (before: unknown, now: unknown) => Object.fromEntries(compareAccess(await accessOf(before), await accessOf(now)).map((c) => [c.operation, c.kind]));

  it("says what opened, closed, changed, came and went", async () => {
    const key = [{ key: [] }];
    assert.deepEqual(await changes(
      api({ "/opened": key, "/closed": [], "/scope": [{ oauth: ["a"] }], "/order": [{ key: [], oauth: ["a", "b"] }, { cert: [] }], "/x/{id}": key, "/gone": key, "/said": undefined }),
      api({ "/opened": [{}, ...key], "/closed": key, "/scope": [{ oauth: ["a", "b"] }], "/order": [{ cert: [] }, { oauth: ["b", "a"], key: [] }], "/x/{name}": key, "/new": [], "/said": [] }),
    ), { "GET /opened": "opened", "GET /closed": "closed", "GET /scope": "changed", "GET /new": "added", "GET /gone": "removed", "GET /said": "changed" });
  });

  it("follows the default of the whole API, and what a scheme is", async () => {
    assert.deepEqual(await changes(api({ "/a": undefined }, [{ key: [] }]), api({ "/a": undefined })), { "GET /a": "opened" });
    assert.deepEqual(await changes(api({ "/a": [{ key: [] }] }), api({ "/a": [{ key: [] }] }, undefined, { key: { type: "apiKey", in: "query", name: "k" } })), { "GET /a": "changed" });
  });
});

describe("apiward access", () => {
  it("lists operations by what they need, and what changed since a revision", () => {
    const git = (...args: string[]) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, args.join(" "));
    writeFileSync(join(dir, ".apiward.yaml"), "apis:\n  shop: { entry: shop.json }\n");
    writeFileSync(join(dir, "shop.json"), JSON.stringify(api({ "/a": [{ key: [] }], "/b": [] })));
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "test");
    git("add", "-A");
    git("commit", "-qm", "base");
    assert.match(run("access", "--base", "HEAD").out, /Nothing changed since HEAD/);
    writeFileSync(join(dir, "shop.json"), JSON.stringify(api({ "/a": [], "/b": [] })));
    const text = run("access", "--base", "HEAD");
    assert.equal(text.status, 0, text.err);
    assert.match(text.out, /^shop: 2 operations, 2 public\n\n {2}public\n {4}GET \/a\n {4}GET \/b\n/);
    assert.ok(text.out.includes('⚠ GET /a: key (API key in header "X-Key") → public'), text.out);
    const { version, apis } = JSON.parse(run("access", "--base", "HEAD", "--format", "json").out);
    assert.deepEqual([version, apis[0].api, apis[0].operations[0].access, apis[0].changes[0].kind], [1, "shop", "public", "opened"]);
  });

  it("says what it can't read", () => {
    writeFileSync(join(dir, "s.graphql"), "type Query { a: Int }\n");
    const graphql = run("access", "s.graphql");
    assert.deepEqual([graphql.status, graphql.out], [0, "s.graphql: only OpenAPI descriptions say which credentials an operation needs\n"]);
    assert.equal(run("access", "missing.yaml").status, 3);
    assert.match(run("access", "shop.json", "--base", "HEAD").err, /--base compares the APIs from \.apiward\.yaml/);
  });

  it("is fast when thousands of operations share long lists", async () => {
    const security = Array.from({ length: 5000 }, (_, i) => ({ [`s${i}`]: Array.from({ length: 200 }, (_, k) => `scope${k}`) }));
    const doc = api(Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`/a${i}/${"{".repeat(20)}`, undefined])), security);
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(doc) }));
    const found = quick("access", () => openapiPack.access!(graph, "3.1.0"), 3000);
    assert.match(found.problems.at(-1) ?? "", /the rest isn't listed/);
    quick("its changes and text", () => accessText([{ api: "a", ...found, changes: compareAccess(found, found) }], "HEAD"), 3000);
  });
});
