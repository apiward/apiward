import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { check, MemoryHost } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

const responses = { 200: { description: "OK" } };
const id = { name: "id", in: "path", required: true, schema: { type: "string" } };
const query = (name: string) => ({ name, in: "query", schema: { type: "string" } });
type Files = Readonly<Record<string, object>>;
const files = (paths: object, more: Files = {}, version: object = { openapi: "3.1.0" }): Files => ({ "a.json": { ...version, info: { title: "A", version: "1" }, paths }, ...more });
const hostOf = (all: Files) => new MemoryHost(Object.fromEntries(Object.entries(all).map(([k, v]) => [`mem:///${k}`, JSON.stringify(v)])));
const found = async (rule: string, all: Files) => {
  const { issues } = await check([{ id: "a", entry: "mem:///a.json" }], { host: hostOf(all), packs: [openapiPack], optional: ["agents", "recommended"], overrides: new Map([["agents/money-has-currency", "warn"]]) });
  return issues.filter((i) => i.ruleId.endsWith(rule)).map((i) => `${i.location.uri.split("/").at(-1)}${i.location.pointer}: ${i.message}`).sort();
};
const RULE = "/path-params-declared";
const lacks = (at: string, method: string, path = "/p/{id}") => `${at}: ${method} ${path} uses {id} but declares no "in: path" parameter named "id"`;

describe("rules: a path item with a $ref and more next to it", () => {
  it("takes the path parameters from both", async () => {
    const x = { get: { responses } };
    for (const version of [{ openapi: "3.1.0" }, { openapi: "3.0.3" }, { swagger: "2.0" }]) {
      const p = version.swagger === undefined ? id : { name: "id", in: "path", required: true, type: "string" };
      assert.deepEqual(await found(RULE, files({ "/p/{id}": { $ref: "x.json", parameters: [p], post: { responses } } }, { "x.json": x }, version)), []);
      assert.deepEqual(await found(RULE, files({ "/p/{id}": { $ref: "x.json", post: { responses } } }, { "x.json": { ...x, parameters: [p] } }, version)), []);
      assert.deepEqual(await found(RULE, files({ "/p/{id}": { $ref: "x.json", post: { responses } } }, { "x.json": x }, version)), [lacks("a.json/paths/~1p~1{id}/post", "POST"), lacks("x.json/get", "GET")]);
    }
  });

  it("looks at each path for itself, and at the operation that counts", async () => {
    const x = { get: { responses } };
    const paths = { "/p/{id}": { $ref: "x.json", parameters: [id] }, "/q/{id}": { $ref: "x.json", "x-a": 1 } };
    assert.deepEqual(await found(RULE, files(paths, { "x.json": x })), [lacks("x.json/get", "GET", "/q/{id}")]);
    assert.deepEqual(await found(RULE, files({ "/p/{id}": { $ref: "x.json", get: { parameters: [id], responses } } }, { "x.json": x })), []);
    assert.deepEqual(await found(RULE, files({ "/p": { $ref: "x.json", parameters: [id] } }, { "x.json": x })), ['a.json/paths/~1p/parameters/0: Path parameter "id" does not appear in the path template "/p"']);
    // What can't be read can have it
    assert.deepEqual(await found(RULE, files({ "/p/{id}": { $ref: "no.json", post: { responses } } })), []);
  });

  it("shows the operations of both to the rules for agents and to the recommended ones", async () => {
    const name = (n: string) => ({ operationId: n, responses });
    const x = { get: name("in x"), put: name("put x") };
    assert.deepEqual((await found("agents/operation-id-is-tool-name", files({ "/p": { $ref: "x.json", post: name("post p"), put: name("put_p") } }, { "x.json": x }))).map((i) => i.split(":")[0]), ["a.json/paths/~1p/post/operationId", "x.json/get/operationId"]);
    // The overridden one counts for another path
    assert.deepEqual((await found("agents/operation-id-is-tool-name", files({ "/p": { $ref: "x.json", put: name("put_p") }, "/q": { $ref: "x.json" } }, { "x.json": x }))).map((i) => i.split(":")[0]), ["x.json/get/operationId", "x.json/put/operationId"]);
    const amount = { name: "amount", in: "query", schema: { type: "integer" } };
    const currency = { name: "currency", in: "query", schema: { type: "string" } };
    assert.equal((await found("agents/money-has-currency", files({ "/p": { $ref: "x.json", "x-a": 1 } }, { "x.json": { parameters: [amount], get: name("a") } }))).length, 1);
    assert.deepEqual(await found("agents/money-has-currency", files({ "/p": { $ref: "x.json", parameters: [currency] } }, { "x.json": { parameters: [amount], get: name("a") } })), []);
  });

  it("counts the operations of both as tools", async () => {
    const all = files({ "/p/{id}": { $ref: "x.json", parameters: [id], post: { operationId: "b", responses } }, "/q": { $ref: "x.json", put: { operationId: "c", responses } } }, { "x.json": { get: { operationId: "a", responses } } });
    const graph = await openapiPack.assemble("mem:///a.json", hostOf(all));
    const tools = openapiPack.tools?.(graph, "3.1.0")?.tools ?? [];
    assert.deepEqual(tools.map((t) => t.operation).sort(), ["GET /p/{id}", "POST /p/{id}", "PUT /q"]);
    const size = (n: string) => tools.find((t) => t.name === n)?.characters ?? 0;
    assert.ok(size("a") > size("c"), "the parameter next to the reference counts for what is behind it");
  });

  it("doesn't depend on the order of the paths", async () => {
    const key = { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } };
    const x = { "x.json": { post: { operationId: "a", responses: { 201: { description: "" } } } } };
    const [p, q]: [[string, object], [string, object]] = [["/p", { $ref: "x.json", parameters: [key] }], ["/q", { $ref: "x.json" }]];
    for (const paths of [[p, q], [q, p]]) {
      const all = files(Object.fromEntries(paths), x);
      assert.equal((await found("agents/create-is-repeatable", all)).length, 1);
      const graph = await openapiPack.assemble("mem:///a.json", hostOf(all));
      assert.equal(openapiPack.tools?.(graph, "3.1.0")?.tools.length, 1);
    }
    assert.deepEqual(await found("agents/create-is-repeatable", files(Object.fromEntries([p]), x)), []);
    // The same problem on two paths comes once
    const other = { $ref: "x.json", parameters: [query("n")] };
    assert.equal((await found("agents/create-is-repeatable", files({ "/p": other, "/q": { $ref: "x.json", parameters: [query("m")] } }, x))).length, 1);
  });

  it("doesn't take an operation of two paths for two with the same description", async () => {
    const x = { "x.json": { get: { operationId: "a", description: "Lists all", responses } } };
    assert.deepEqual(await found("agents/description-tells-apart", files({ "/p": { $ref: "x.json", parameters: [query("n")] }, "/q": { $ref: "x.json" } }, x)), []);
  });

  it("looks at pages and bodies with the parameters of each path", async () => {
    const list = { "x.json": { get: { operationId: "a", responses: { 200: { description: "", content: { "application/json": { schema: { type: "object", properties: { items: { type: "array", items: { type: "object" } } } } } } } } } } };
    const paged: [string, object] = ["/p", { $ref: "x.json", parameters: [query("page")] }];
    const plain: [string, object] = ["/q", { $ref: "x.json" }];
    for (const paths of [[paged, plain], [plain, paged]]) assert.equal((await found("agents/page-says-more", files(Object.fromEntries(paths), list))).length, 1);
    const body: [string, object] = ["/p", { $ref: "x.json", parameters: [{ name: "b", in: "body", schema: { type: "object", properties: { price: { type: "number" } } } }] }];
    for (const paths of [[body, plain], [plain, body]]) assert.equal((await found("agents/money-is-exact", files(Object.fromEntries(paths), { "x.json": { post: { responses } } }, { swagger: "2.0" }))).length, 1);
  });

  it("says nothing about parameters that can be in a file that is missing", async () => {
    const post = { post: { responses: { 201: { description: "" } } } };
    for (const x of [{}, { "x.json": { $ref: "missing.json", "x-a": 1 } }] as Files[]) assert.deepEqual(await found("agents/create-is-repeatable", files({ "/p": { $ref: "x.json", ...post } }, x)), []);
  });

  it("follows long chains to their end", async () => {
    const chain = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`c${i}.json`, i === 29 ? { get: { operationId: "bad name", responses } } : { $ref: `c${i + 1}.json`, "x-a": 1 }]));
    assert.equal((await found("agents/operation-id-is-tool-name", files({ "/p": { $ref: "c0.json", "x-a": 1 } }, chain))).length, 1);
  });
});
