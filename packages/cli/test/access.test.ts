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

const graphOf = (api: unknown) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(api) }));
const accessOf = async (api: unknown): Promise<ApiAccess> => {
  const graph = await graphOf(api);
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
    assert.deepEqual(found.requirements[found.operations[3]!.requirement]?.ways, [[{ scheme: "oauth", scopes: ["write", "admin"] }, { scheme: "key", scopes: [] }], [{ scheme: "cert", scopes: [] }]]);
    assert.deepEqual({ ...found.schemes }, { oauth: { about: "OAuth 2", addresses: [] }, key: { about: 'API key in header "X-Key"', addresses: [] }, cert: { about: "client certificate", addresses: [] } });
    assert.deepEqual(found.problems, []);
  });

  it("differs between nothing said and public", async () => {
    assert.deepEqual(kinds(await accessOf(api({ "/a": undefined, "/b": [] }))), { "/a": "unsaid", "/b": "public" });
    assert.deepEqual(kinds(await accessOf(api({ "/a": undefined }, []))), { "/a": "public" });
  });

  it("never takes a mistake for public", async () => {
    const found = await accessOf({ ...api({ "/a": ["key"], "/b": [{ gone: [] }], "/c": [{ odd: [] }] }, undefined, { odd: { type: "constructor" } }) });
    assert.deepEqual(kinds(found), { "/a": "unsaid", "/b": "protected", "/c": "protected" });
    assert.deepEqual([found.schemes["gone"], found.schemes["odd"]?.about], [null, "constructor"]);
    assert.deepEqual(found.problems.map((p) => p.split(",")[0]), ["a security requirement isn't an object", 'there is no security scheme "gone"']);
    const lost = await accessOf({ ...api({}), paths: { "/lost": { $ref: "#/components/pathItems/gone" } } });
    assert.deepEqual([lost.operations, lost.problems], [[], ["the operations of /lost can't be read, so they aren't listed"]]);
  });

  it("says what is written wrongly, or can't be listed", async () => {
    const problems = async (doc: unknown) => (await accessOf(doc)).problems.map((p) => p.split(", so")[0]);
    for (const own of [{ key: [] }, null]) {
      const found = await accessOf(api({ "/a": own }, [{ key: [] }]));
      assert.deepEqual([found.operations[0]?.access, found.operations[0]?.inherited], ["unsaid", false]);
      assert.match(found.problems.join(), /a security isn't a list/);
    }
    for (const scopes of ["write", [1]]) assert.deepEqual(await problems(api({ "/a": [{ oauth: scopes }] })), ["the scopes of a security scheme aren't a list of texts"]);
    assert.deepEqual(await problems({ ...api({}), paths: { orders: { get: { security: [], responses } }, "x-more": {} } }), ["the operations of orders can't be read"]);
    const inFile = { ...api({}), paths: { $ref: "#/components/x-paths" }, components: { "x-paths": { "/a": { get: { responses } }, "/b": { $ref: "#/gone" }, c: {} } } };
    assert.deepEqual([kinds(await accessOf(inFile)), await problems(inFile)], [{ "/a": "unsaid" }, ["the operations of /b can't be read", "the operations of c can't be read"]]);
    assert.deepEqual(await problems({ ...api({}), paths: { $ref: "#/gone" } }), ["the paths can't be read"]);
    const shared = { ...api({}), paths: { "/a": { $ref: "#/components/pathItems/a", delete: { security: [], responses } } }, components: { pathItems: { a: { get: { responses } } } } };
    assert.deepEqual(await problems(shared), ["/a has a $ref and operations next to it, which aren't listed: DELETE"]);
  });

  it("is read in Swagger 2.0 too", async () => {
    const found = await accessOf({ swagger: "2.0", info: { title: "A", version: "1" }, securityDefinitions: { login: { type: "basic" } }, security: [{ login: [] }], paths: { "/a": { get: { responses } } } });
    assert.deepEqual([kinds(found), found.schemes["login"]?.about], [{ "/a": "protected" }, "HTTP basic"]);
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

describe("what is compared", () => {
  const compared = async (before: unknown, now: unknown) => compareAccess(await accessOf(before), await accessOf(now));
  const scopes = (n: number) => Array.from({ length: n }, (_, i) => `scope${i}`);

  it("is everything, also of long lists", async () => {
    const [change] = await compared(api({ "/a": [{ oauth: scopes(201) }] }), api({ "/a": [{ oauth: scopes(200) }] }));
    assert.equal(change?.kind, "changed");
    assert.ok(change.before?.endsWith("[oauth: scope200]"), change.before);
    assert.deepEqual(await compared(api({ "/a": [{ oauth: scopes(200) }] }), api({ "/a": [{ oauth: scopes(200).reverse() }] })), []);
  });

  it("is who gives credentials, and not what a scheme is called", async () => {
    const oidc = (url: string) => api({ "/a": [{ oidc: [] }] }, undefined, { oidc: { type: "openIdConnect", openIdConnectUrl: url } });
    const [change] = await compared(oidc("https://a.example.com"), oidc("https://b.example.com"));
    assert.deepEqual([change?.before, change?.after], ["oidc (OpenID Connect) [openIdConnectUrl https://a.example.com]", "oidc (OpenID Connect) [openIdConnectUrl https://b.example.com]"]);
    assert.deepEqual(await compared(api({ "/a": [{ key: [] }] }), api({ "/a": [{ other: [] }] }, undefined, { other: SCHEMES.key })), []);
    const key = (where: string, name: string) => api({ "/a": [{ key: [] }] }, undefined, { key: { type: "apiKey", in: where, name } });
    assert.deepEqual(await compared(key("header", "X-Key"), key("header", "x-key")), []);
    assert.equal((await compared(key("query", "Key"), key("query", "key"))).length, 1);
  });

  it("is the same through an upgrade from Swagger 2.0", async () => {
    const urls = { authorizationUrl: "https://a.example.com/auth", tokenUrl: "https://a.example.com/token" };
    const two = { swagger: "2.0", info: { title: "A", version: "1" }, securityDefinitions: { o: { type: "oauth2", flow: "accessCode", ...urls, scopes: {} } }, paths: { "/a": { get: { security: [{ o: ["x"] }], responses } } } };
    assert.deepEqual(await compared(two, api({ "/a": [{ o: ["x"] }] }, undefined, { o: { type: "oauth2", flows: { authorizationCode: { ...urls, scopes: {} } } } })), []);
  });

  it("keeps paths apart that differ in the name of a parameter", async () => {
    const before = api({ "/a/{x}": [{ key: [] }], "/a/{y}": [] });
    assert.deepEqual(await compared(before, before), []);
    assert.deepEqual((await compared(before, api({ "/a/{x}": [], "/a/{y}": [] }))).map((c) => [c.operation, c.kind]), [["GET /a/{x}", "opened"]]);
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

  it("doesn't take what git can't know for new, and says which APIs are gone", () => {
    const root = mkdtempSync(join(dir, "refs-"));
    const at = (...args: string[]) => spawnSync(process.execPath, [MAIN, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    const git = (...args: string[]) => assert.equal(spawnSync("git", args, { cwd: root }).status, 0, args.join(" "));
    const orders = (security: unknown) => writeFileSync(join(root, "orders.json"), JSON.stringify({ get: { security, responses } }));
    writeFileSync(join(root, ".apiward.yaml"), "apis:\n  shop: { entry: shop.json }\n  old: { entry: old.json }\n");
    writeFileSync(join(root, "shop.json"), JSON.stringify({ ...api({}), paths: { "/orders": { $ref: "./orders.json" } } }));
    writeFileSync(join(root, "old.json"), JSON.stringify(api({ "/a": [] })));
    writeFileSync(join(root, ".gitignore"), "orders.json\n");
    orders([{ key: [] }]);
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "test");
    git("add", "-A");
    git("commit", "-qm", "base");
    orders([]);
    writeFileSync(join(root, ".apiward.yaml"), "apis:\n  shop: { entry: shop.json }\n");
    const { status, stdout } = at("access", "--base", "HEAD");
    assert.equal(status, 3, stdout);
    assert.match(stdout, /✖ can't be compared with HEAD: orders\.json is ignored by git, so nobody can say what it had\n\nold: was in HEAD, and isn't in the config any more\n$/);
  });

  it("names the API that a new version is compared with", () => {
    writeFileSync(join(dir, ".apiward.yaml"), "apis:\n  shop: { entry: shop.json }\n  shop-v2: { entry: shop2.json, supersedes: shop }\n");
    writeFileSync(join(dir, "shop2.json"), JSON.stringify(api({ "/a": [{ key: [] }] })));
    const { out } = run("access", "--base", "HEAD", "--api", "shop-v2");
    assert.match(out, /Changed since shop at HEAD:\n {4}- GET \/b: gone, was public\n$/);
    assert.equal(JSON.parse(run("access", "--base", "HEAD", "--api", "shop-v2", "--format", "json").out).apis[0].against, "shop");
  });

  it("says what it can't read", () => {
    writeFileSync(join(dir, "s.graphql"), "type Query { a: Int }\n");
    const graphql = run("access", "s.graphql");
    assert.deepEqual([graphql.status, graphql.out], [0, "s.graphql: only OpenAPI descriptions say which credentials an operation needs\n"]);
    assert.equal(run("access", "missing.yaml").status, 3);
    assert.match(run("access", "shop.json", "--base", "HEAD").err, /--base compares the APIs from \.apiward\.yaml/);
  });

  it("is fast when one scheme with many addresses is used everywhere", async () => {
    const n = 10_000;
    const doc = (host: string) => {
      const flows = Object.fromEntries([...Array.from({ length: n }, (_, i) => `f${i}`), "password"].map((name) => [name, { tokenUrl: `https://${host}/${"a".repeat(name === "password" ? 1_000_000 : 1)}`, scopes: {} }]));
      const every = Array.from({ length: n }, (_, i) => ({ o: [`every${i}`] }));
      return api({ "/every": every, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`/a${i}`, [{ o: [`s${i}`] }]])) }, undefined, { o: { type: "oauth2", flows } });
    };
    const [old, found] = [await graphOf(doc("a.example.com")), await graphOf(doc("b.example.com"))].map((graph) => quick("access with many flows", () => openapiPack.access!(graph, "3.1.0"), 3000)) as [ApiAccess, ApiAccess];
    assert.equal(quick("changes with many flows", () => compareAccess(old, found), 3000).length, n + 1);
  });

  it("is fast and small when thousands of operations share long lists", async () => {
    const paths = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`/a${i}/${"{".repeat(20)}`, undefined]));
    const long = (n: number) => Array.from({ length: 2000 }, (_, i) => ({ [`s${i}`]: Array.from({ length: n }, (_, k) => `scope${k}`) }));
    const wrong = Array.from({ length: 300_000 }, () => 0);
    for (const [what, before, now] of [["scopes", long(100), long(99)], ["wrong entries", wrong, []]] as const) {
      const [old, found] = [await graphOf(api(paths, before)), await graphOf(api(paths, now))].map((graph) => quick(`access with many ${what}`, () => openapiPack.access!(graph, "3.1.0"), 3000)) as [ApiAccess, ApiAccess];
      const report = quick(`changes with many ${what}`, () => ({ api: "a", ...found, changes: compareAccess(old, found) }), 3000);
      const [text, json] = quick(`output with many ${what}`, () => [accessText([report], "HEAD"), JSON.stringify(report, null, 2)] as const, 3000);
      assert.equal(report.changes.length, 10_000);
      assert.ok(text.length + json.length < 60_000_000, `${text.length} ${json.length}`);
    }
  });
});
