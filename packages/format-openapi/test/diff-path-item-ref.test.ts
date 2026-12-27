import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffApis, MemoryHost } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

const responses = { 200: { description: "OK" } };
const query = (name: string, type: string, more: object = {}) => ({ name, in: "query", schema: { type }, ...more });
const op = (...parameters: object[]) => ({ parameters, responses });
type Files = Readonly<Record<string, object>>;
const changes = async (before: Files, after: Files) => {
  const host = (files: Files) => new MemoryHost(Object.fromEntries(Object.entries(files).map(([name, value]) => [`mem:///${name}`, JSON.stringify(value)])));
  const load = (files: Files) => openapiPack.assemble("mem:///a.json", host(files));
  const result = diffApis(await load(before), await load(after), openapiPack);
  assert.deepEqual(result.toolErrors, []);
  return result.changes.map((c) => `${c.kind} ${c.subject}`).sort();
};
const api = (beside: object, target: object, openapi = "3.1.0"): Files => ({ "a.json": { openapi, info: { title: "A", version: "1" }, paths: { "/p": { $ref: "x.json", ...beside } } }, "x.json": target });
const TYPE = "type-changed GET /p query q";

describe("diff: a path item with a $ref and more next to it", () => {
  it("compares what the $ref leads to, whatever is next to it", async () => {
    const target = (type: string) => ({ get: op(query("q", type)) });
    for (const beside of [{}, { summary: "S" }, { "x-internal": true }, { servers: [{ url: "https://a.example" }] }, { parameters: [query("other", "string")] }, { post: op() }]) {
      assert.deepEqual(await changes(api(beside, target("string")), api(beside, target("integer"))), [TYPE], JSON.stringify(beside));
      assert.deepEqual(await changes(api(beside, target("string")), api(beside, {})), ["operation-removed GET /p"], JSON.stringify(beside));
    }
  });

  it("is the same as one that has everything", async () => {
    const split = api({ post: op(query("b", "string")), parameters: [query("s", "string")], servers: [{ url: "https://a.example" }] }, { get: op(query("q", "string")), parameters: [query("t", "string")] });
    const whole: Files = { "a.json": { openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/p": { servers: [{ url: "https://a.example" }], parameters: [query("s", "string"), query("t", "string")], get: op(query("q", "string")), post: op(query("b", "string")) } } } };
    assert.deepEqual([await changes(split, whole), await changes(whole, split)], [[], []]);
  });

  it("takes what is next to it if both have the same", async () => {
    const both = (beside: string, target: string) => api({ get: op(query("q", beside)), parameters: [query("s", beside)] }, { get: op(query("q", target)), parameters: [query("s", target)] });
    assert.deepEqual(await changes(both("string", "string"), both("string", "integer")), []);
    assert.deepEqual(await changes(both("string", "string"), both("integer", "string")), [TYPE, "type-changed GET /p query s"]);
  });

  it("follows several, and says if one leads nowhere", async () => {
    const chain = (type: string) => ({ ...api({ post: op() }, { $ref: "y.json", put: op() }), "y.json": { get: op(query("q", type)) } });
    assert.deepEqual(await changes(chain("string"), chain("integer")), [TYPE]);
    const { "y.json": _, ...lost } = chain("string");
    assert.deepEqual((await changes(chain("string"), lost)).map((c) => c.split(" ")[0]), ["reference-lost"]);
    const circle = api({ post: op() }, { $ref: "a.json#/paths/~1p", get: op(query("q", "string")) });
    assert.deepEqual(await changes(circle, circle), []);
  });

  it("does so for Swagger 2.0, webhooks and callbacks", async () => {
    const swagger = (type: string): Files => ({ "a.json": { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/p": { $ref: "x.json", post: { responses } } } }, "x.json": { get: { parameters: [{ name: "q", in: "query", type }], responses } } });
    assert.deepEqual(await changes(swagger("string"), swagger("integer")), [TYPE]);
    assert.deepEqual(await changes(swagger("string"), api({ post: op() }, { get: op(query("q", "string")) })), []);
    const body = (type: string) => ({ post: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { n: { type } } } } } }, responses } });
    const webhook = (type: string): Files => ({ "a.json": { openapi: "3.1.0", info: { title: "A", version: "1" }, webhooks: { w: { $ref: "x.json", "x-a": 1 } } }, "x.json": body(type) });
    assert.equal((await changes(webhook("string"), webhook("integer"))).length, 1);
    const callback = (type: string): Files => ({ "a.json": { openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/p": { get: { responses, callbacks: { c: { "{$request.query.u}": { $ref: "x.json", "x-a": 1 } } } } } } }, "x.json": body(type) });
    assert.equal((await changes(callback("string"), callback("integer"))).length, 1);
  });

  it("takes the nearest body of Swagger 2.0", async () => {
    const body = (type: string) => ({ in: "body", name: "b", schema: { type } });
    const field = (type: string, name = "f") => ({ in: "formData", name, type });
    const both = (beside: object[], target: object[]): Files => ({ "a.json": { swagger: "2.0", info: { title: "A", version: "1" }, consumes: ["multipart/form-data"], paths: { "/p": { $ref: "x.json", parameters: beside } } }, "x.json": { parameters: target, post: { responses } } });
    for (const p of [body, field]) {
      assert.deepEqual(await changes(both([p("string")], [p("string")]), both([p("string")], [p("integer")])), [], p.name);
      assert.equal((await changes(both([p("string")], [p("string")]), both([p("integer")], [p("string")]))).length, 1, p.name);
    }
    assert.equal((await changes(both([field("string")], [field("string", "g")]), both([field("string")], [field("integer", "g")]))).length, 1);
    assert.deepEqual(await changes(both([field("string")], [body("string")]), both([field("string")], [body("integer")])), []);
  });

  it("compares what is still known if the last $ref leads nowhere in either version", async () => {
    const gone = "https://remote.example/y.json";
    const info = { title: "A", version: "1" };
    const three = (post: object, target: object = { $ref: gone, put: op() }) => api(post, target);
    const two = (post: object): Files => ({ "a.json": { swagger: "2.0", info, paths: { "/p": { $ref: "x.json", ...post } } }, "x.json": { $ref: gone, put: { responses } } });
    const direct = (post: object): Files => ({ "a.json": { swagger: "2.0", info, paths: { "/p": { $ref: "no.json", ...post } } } });
    const post = { post: { responses } };
    const get2 = (type: string) => ({ get: { parameters: [{ name: "q", in: "query", type }], responses } });
    for (const make of [three, two, direct]) {
      assert.deepEqual((await changes(make(post), make(post))), [], make.name);
      assert.ok((await changes(make({ ...post, "x-a": 1 }), make({ "x-a": 1 }))).includes("operation-removed POST /p"), make.name);
    }
    for (const make of [two, direct]) assert.ok((await changes(make(get2("string")), make(get2("integer")))).includes(TYPE), make.name);
    assert.deepEqual((await changes(three(post, { put: op() }), three(post))).map((c) => c.split(" ")[0]), ["reference-lost"]);
    const callback = (item: object): Files => ({ "a.json": { openapi: "3.1.0", info, paths: { "/p": { get: { responses, callbacks: { c: { "{$request.query.u}": { $ref: "x.json", "x-a": 1, ...item } } } } } } }, "x.json": { $ref: gone, put: op() } });
    assert.deepEqual((await changes(callback(post), callback({}))).map((c) => c.split(" ")[0]), ["callback-removed"]);
  });

  it("doesn't take what couldn't be read before for new, or the other way around", async () => {
    const info = { title: "A", version: "1" };
    const beside = { get: { responses } };
    const behind3 = { parameters: [query("q", "string", { required: true })], servers: [{ url: "https://b.example" }], put: op() };
    const three = (target?: object): Files => ({ "a.json": { openapi: "3.1.0", info, servers: [{ url: "https://a.example" }], paths: { "/p": { $ref: "x.json", ...beside } } }, ...(target && { "x.json": target }) });
    const two = (target?: object): Files => ({ "a.json": { swagger: "2.0", info, paths: { "/p": { $ref: "x.json", ...beside } } }, ...(target && { "x.json": target }) });
    const behind2 = [{ in: "query", name: "q", type: "string", required: true }, { in: "body", name: "b", required: true, schema: { type: "string" } }];
    for (const [without, whole] of [[three(), three(behind3)], [two(), two({ parameters: behind2 })]] as const) {
      assert.deepEqual(await changes(without, whole), []);
      assert.deepEqual(await changes(whole, without), ["reference-lost /p"]);
    }
    // What is next to the reference was known
    const more = three(behind3);
    const known: Files = { ...more, "a.json": { ...more["a.json"], paths: { "/p": { $ref: "x.json", ...beside, parameters: [query("n", "string", { required: true })] } } } };
    assert.deepEqual(await changes(three(), known), ["request-parameter-required-added GET /p query n"]);
  });

  it("says that a $ref is lost if a later one was lost before", async () => {
    const target = { $ref: "https://remote.example/y.json", parameters: [query("q", "string")], get: { ...op(), deprecated: true } };
    const { "x.json": _, ...without } = api({ post: op() }, target);
    assert.deepEqual(await changes(api({ post: op() }, target), without), ["reference-lost /p"]);
    const callback = (files: Files): Files => ({ ...files, "a.json": { openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/p": { get: { responses, callbacks: { c: { "{$request.query.u}": { $ref: "x.json", post: op() } } } } } } } });
    assert.deepEqual((await changes(callback({ "x.json": target }), callback({}))).map((c) => c.split(" ")[0]), ["reference-lost"]);
  });

  it("isn't misled by an empty operation next to the $ref", async () => {
    const swagger = (type: string): Files => ({ "a.json": { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/p": { $ref: "x.json", get: null } } }, "x.json": { get: { parameters: [{ name: "q", in: "query", type }], responses } } });
    assert.deepEqual(await changes(swagger("string"), swagger("integer")), [TYPE]);
    assert.deepEqual(await changes(api({ get: null }, { get: op(query("q", "string")) }), api({ get: null }, { get: op(query("q", "integer")) })), [TYPE]);
  });

  it("compares all that could be read in both versions", async () => {
    const info = { title: "A", version: "1" };
    const files = (version: object, item: object, target?: object): Files => ({ "a.json": { ...version, info, paths: { "/p": { $ref: "x.json", ...item } } }, ...(target && { "x.json": target }) });
    const [v2, v32] = [{ swagger: "2.0" }, { openapi: "3.2.0" }];
    const field = (name: string, type: string, more: object = {}) => ({ in: "formData", name, type, ...more });
    const post = { post: { consumes: ["multipart/form-data"], responses } };
    const form = (...parameters: object[]) => ({ parameters });
    const kinds = async (before: Files, after: Files) => (await changes(before, after)).map((c) => c.split(" ")[0]);
    // A field next to the reference, or that moved behind it, and a new one that can have been there before
    const g = field("g", "string", { required: true });
    assert.deepEqual(await kinds(files(v2, { ...post, ...form(field("f", "string")) }), files(v2, { ...post, ...form(field("f", "integer")) }, form(g))), ["type-changed"]);
    assert.deepEqual(await kinds(files(v2, { ...post, ...form(field("f", "string")) }), files(v2, post, form(field("f", "integer"), g))), ["type-changed"]);
    const body = (type: string) => form({ in: "body", name: "b", schema: { type } });
    assert.deepEqual(await kinds(files(v2, { ...post, ...body("string") }), files(v2, post, body("integer"))), ["type-changed"]);
    // Servers that were known
    const server = (name: string) => ({ servers: [{ url: `https://${name}.example` }] });
    assert.ok((await kinds(files(v32, { get: op(), ...server("a") }), files(v32, { get: op() }, server("b")))).includes("server-removed"));
    // One more step to the same lost reference
    const gone = "https://remote.example/y.json";
    const q = query("q", "string", { required: true });
    assert.deepEqual(await kinds(files(v32, { $ref: gone, get: op() }), files(v32, { get: op() }, { $ref: gone, parameters: [q] })), ["request-parameter-required-added"]);
    // A form as the query string can have been there before
    const search = { name: "s", in: "querystring", required: true, content: { "application/x-www-form-urlencoded": { schema: { type: "object", required: ["q"], properties: { q: { type: "string" } } } } } };
    assert.deepEqual(await kinds(files(v32, { get: op() }), files(v32, { get: op() }, { parameters: [search] })), []);
  });

  it("knows how far it could read without anything next to the $ref", async () => {
    const target = { $ref: "https://remote.example/y.json", get: { ...op(), deprecated: true } };
    const { "x.json": _, ...without } = api({}, target);
    assert.deepEqual(await changes(api({}, target), without), ["reference-lost /p"]);
    const swagger = (type: string): Files => ({ "a.json": { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/p": { $ref: "x.json" } } }, "x.json": { $ref: "https://remote.example/y.json", get: { parameters: [{ name: "q", in: "query", type }], responses } } });
    assert.deepEqual(await changes(swagger("string"), swagger("integer")), [TYPE]);
  });

  it("goes by the files that references lead to, and not by how they are written", async () => {
    const gone = "https://remote.example/y.json";
    const kinds = async (before: Files, after: Files) => (await changes(before, after)).map((c) => c.split(" ")[0]);
    for (const version of [{ openapi: "3.1.0" }, { swagger: "2.0" }]) {
      const files = (item: object, more: Files = {}): Files => ({ "a.json": { ...version, info: { title: "A", version: "1" }, paths: { "/p": item } }, ...more });
      const what = JSON.stringify(version);
      const old = { $ref: gone, get: { responses, deprecated: true } };
      // Deleted, also with a new file on the way
      assert.deepEqual(await kinds(files({ $ref: "x.json" }, { "x.json": old }), files({ $ref: "x.json" })), ["reference-lost"], what);
      assert.deepEqual(await kinds(files({ $ref: "x.json" }, { "x.json": old }), files({ $ref: "mid.json" }, { "mid.json": { $ref: "x.json" } })), ["reference-lost"], what);
      // Without an operation that was known
      assert.deepEqual(await kinds(files({ $ref: "x.json" }, { "x.json": { $ref: gone } }), files({ $ref: "x.json" })), ["reference-unresolved"], what);
      // Moved to another folder, and the same file is missing
      const get = { get: { responses } };
      assert.ok(!(await kinds(files({ $ref: "paths/p.json" }, { "paths/p.json": { $ref: "gone.json", ...get } }), files({ $ref: "paths/gone.json", ...get }))).includes("reference-lost"), what);
      // A repair that removes a file on the way
      const q = version.openapi === undefined ? { name: "q", in: "query", type: "string", required: true } : query("q", "string", { required: true });
      assert.deepEqual(await kinds(files({ $ref: "mid.json", ...get }, { "mid.json": { $ref: "x.json", parameters: [] } }), files({ $ref: "x.json", ...get }, { "x.json": { parameters: [q] } })), [], what);
    }
  });

  it("compares the form of a Swagger 2.0 operation although its path has a body", async () => {
    const files = (type: string): Files => ({ "a.json": { swagger: "2.0", info: { title: "A", version: "1" }, consumes: ["multipart/form-data"], paths: { "/p": { parameters: [{ in: "body", name: "b", schema: {} }], post: { parameters: [{ in: "formData", name: "f", type }], responses } } } } });
    assert.equal((await changes(files("string"), files("integer"))).length, 1);
  });

  it("knows for each file whether the other version could read it", async () => {
    const q = query("q", "string", { required: true });
    const files = (item: object, more: Files): Files => ({ "a.json": { openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/p": item } }, ...more });
    // One more file on the way, and a change in one that could be read
    const before = files({ $ref: "x.json", get: op() }, { "x.json": { $ref: "gone.json", parameters: [] } });
    const after = files({ $ref: "mid.json", get: op() }, { "mid.json": { $ref: "x.json", parameters: [] }, "x.json": { parameters: [q] } });
    assert.deepEqual(await changes(before, after), ["request-parameter-required-added GET /p query q"]);
    // Nothing next to the reference, and another file is the first one now
    assert.deepEqual(await changes(files({ $ref: "mid.json" }, { "mid.json": { $ref: "x.json", get: op() } }), files({ $ref: "x.json" }, { "x.json": { parameters: [q], get: op() } })), []);
  });
});
