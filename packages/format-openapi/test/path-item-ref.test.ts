import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { check, MemoryHost } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

const responses = { 200: { description: "OK" } };
const id = { name: "id", in: "path", required: true, schema: { type: "string" } };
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
});
