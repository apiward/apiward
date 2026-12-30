import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryHost, type MockSession } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { quick } from "./slow-input.ts";

const each = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const json = (schema: object) => ({ content: { "application/json": { schema } } });
const parameters = [{ name: "id", in: "path", required: true, schema: { type: "string" } }];

describe("contracts made to be slow: mocks that remember", () => {
  it("many links, expressions and properties", async () => {
    const wide = { type: "object", required: ["id"], properties: { id: { type: "string" }, ...Object.fromEntries(each(5000, (i) => [`p${i}`, { type: "integer" }])) } };
    const names = each(20_000, (i) => `r${i}`);
    const strict = { type: "object", required: names, properties: Object.fromEntries(names.map((name) => [name, { type: "integer" }])) };
    const links = (parameter: (i: number) => unknown, n: number) => Object.fromEntries(each(n, (i) => [`l${i}`, { operationId: "last", parameters: { id: parameter(i) } }]));
    const post = (more: object = {}) => ({ post: { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", ...json({ $ref: "#/components/schemas/wide" }), links: more } } } });
    const one = { parameters, get: { responses: { 200: { description: "OK", ...json({ $ref: "#/components/schemas/wide" }) } } }, put: { requestBody: json({ $ref: "#/components/schemas/wide" }), responses: { 200: { description: "OK", ...json({ $ref: "#/components/schemas/wide" }) } } } };
    const paths = {
      ...Object.fromEntries(each(3000, (i) => [`/a${i}`, post()])),
      ...Object.fromEntries(each(3000, (i) => [`/a${i}/{id}`, one])),
      "/links": post(links((i) => i, 20_000)),
      "/text": post({ l: { operationId: "text", parameters: { id: "{$response.body#/id}{$request.query.q}".repeat(20_000) } } }),
      "/text/{id}": { parameters, get: { ...one.get, operationId: "text" } },
      "/deep": post({ l: { operationId: "deep", parameters: { id: `$response.body#${"/a".repeat(200_000)}` } } }),
      "/deep/{id}": { parameters, get: { ...one.get, operationId: "deep" } },
      [`/${"{".repeat(50_000)}`]: post(),
      "/wide": post(Object.fromEntries(each(10_000, (i) => [`l${i}`, { operationId: "wide", parameters: { id: i } }]))),
      "/x/{id}": { parameters, get: { operationId: "wide", responses: Object.fromEntries(each(10_000, (i) => [String(200 + i), { description: "OK" }])) } },
      ...Object.fromEntries(each(1000, (i) => [`/shared${i}`, { post: { responses: { 201: { $ref: "#/components/responses/shared" } } } }])),
      "/strict": { post: { responses: { 201: { description: "Made", ...json({ type: "object", required: ["id"], properties: { id: { type: "string" } } }) } } } },
      "/strict/{id}": { parameters, get: { responses: { 200: { description: "OK", ...json({ $ref: "#/components/schemas/strict" }) } } } },
      "/few": { post: { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", ...json({ $ref: "#/components/schemas/few" }) } } } },
      "/few/{id}": { parameters, get: { responses: { 200: { description: "OK", ...json({ $ref: "#/components/schemas/few" }) } } } },
      ...Object.fromEntries(each(10_000, (i) => [`/same/{id}?${i}`, i === 0 ? one : { parameters, get: one.get }])),
      "/last/{id}": { parameters, get: { ...one.get, operationId: "last" } },
    };
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas: { wide, strict, few: { ...wide, properties: { ...wide.properties, id: { type: "string", pattern: "^\\d{2}$" } } } }, responses: { shared: { description: "OK", links: links((i) => i, 5000) } } } }) }));
    const kept = new Map<string, string>();
    let count = 0;
    const session: MockSession = { get: (k) => kept.get(k), set: (k, v) => (kept.set(k, v), true), delete: (k) => void kept.delete(k), list: (start) => [...kept].flatMap(([k, v]) => (k.startsWith(start) ? [v] : [])), answered: () => undefined, remember: () => undefined, next: () => count++ };
    const mock = quick("made", () => openapiPack.mock!(graph, "3.1.0", { seed: 1, invalidStatus: 422, sessions: () => session }), 10_000);
    const call = (method: string, path: string, body?: object) => {
      const found = mock.find(method, path);
      assert.ok(found !== undefined && "answer" in found, path);
      return found.answer({ path, query: "q=1&".repeat(4000), headers: { "content-type": "application/json" }, body: body === undefined ? "" : JSON.stringify(body) });
    };
    const large = { id: "x", ...Object.fromEntries(each(5000, (i) => [`p${i}`, i])) };
    for (const path of ["/a1", "/links", "/text", "/deep"]) quick(`POST ${path}`, () => call("POST", path, large));
    quick("POST with much to add", () => call("POST", "/strict"));
    for (let i = 0; i < 100; i++) kept.set(JSON.stringify(["/few/{id}", String(i).padStart(2, "0")]), "{}");
    const { id: _, ...rest } = large;
    quick("POST without an id left", () => call("POST", "/few", rest));
    // The id is taken over from the request, so each try gives the same
    quick("POST again", () => call("POST", "/a1", large));
    assert.equal(quick("GET", () => call("GET", "/a1/x")).status, 200);
    assert.equal(quick("PUT", () => call("PUT", "/a1/x", { id: "x" })).status, 200);
  });

  it("a JSON Patch with many operations on a large resource", async () => {
    const paths = {
      "/t": { post: { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", headers: { Location: { schema: { type: "string" } } } } } } },
      "/t/{id}": { parameters, get: { responses: { 200: { description: "OK", ...json({ type: "object" }) } } }, patch: { requestBody: { content: { "application/json-patch+json": { schema: { type: "array" } } } }, responses: { 200: { description: "OK", ...json({ type: "object" }) } } } },
    };
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths }) }));
    const large = JSON.stringify({ list: each(100_000, (i) => i), names: Object.fromEntries(each(50_000, (i) => [`p${i}`, i])) });
    const kept = new Map([['["/t/{id}","x"]', large]]);
    const session: MockSession = { get: (k) => kept.get(k), set: (k, v) => (kept.set(k, v), true), delete: (k) => void kept.delete(k), list: () => [], next: () => 1, answered: () => undefined, remember: () => undefined };
    const mock = openapiPack.mock!(graph, "3.1.0", { seed: 1, invalidStatus: 422, sessions: () => session });
    const found = mock.find("PATCH", "/t/x");
    assert.ok(found !== undefined && "answer" in found);
    const patch = (operation: (i: number) => object) => found.answer({ path: "/t/x", query: "", headers: { "content-type": "application/json-patch+json" }, body: JSON.stringify(each(1000, operation)) });
    for (const operation of [
      () => ({ op: "add", path: "/list/0", value: 1 }),
      () => ({ op: "remove", path: "/list/0" }),
      () => ({ op: "move", from: "/list/0", path: "/list/-" }),
      () => ({ op: "test", path: "/names", value: {} }),
      () => ({ op: "copy", from: "/names", path: "/list/-" }),
      (i: number) => ({ op: "copy", from: "", path: `/c${i}` }),
    ]) {
      quick(JSON.stringify(operation(1)), () => patch(operation));
      kept.set('["/t/{id}","x"]', large);
    }
    kept.set('["/t/{id}","x"]', "{}");
    // Each is one level deeper
    quick("deep", () => patch((i) => ({ op: "add", path: "/a".repeat(i + 1), value: {} })));
    assert.equal(kept.get('["/t/{id}","x"]'), "{}");
  });

  it("lists of large resources, with much around them", async () => {
    const wide = { type: "object", required: ["id"], properties: { id: { type: "string" }, ...Object.fromEntries(each(2000, (i) => [`p${i}`, { type: "integer" }])) } };
    const list = { type: "array", items: { $ref: "#/components/schemas/wide" } };
    const around = { ...Object.fromEntries(each(3000, (i) => [`list${i}`, list])), ...Object.fromEntries(each(3000, (i) => [`o${i}`, { type: "object", required: ["next"], properties: { next: { type: "string", minLength: 1 } } }])) };
    const get = (schema: object, more: object = {}) => ({ get: { responses: { 200: { description: "OK", content: { "application/json": { schema, ...more } } } } } });
    const paths = {
      "/a": get({ type: "object", required: ["items"], properties: { items: list, ...around } }, { example: { items: [], ...Object.fromEntries(each(3000, (i) => [`o${i}`, { next: "x" }])) } }),
      ...Object.fromEntries(["", ...each(40, String)].map((i) => [`/a${i}/{id}`, { parameters, ...get({ $ref: "#/components/schemas/wide" }), put: { responses: { 200: { description: "OK" } } } }])),
      ...Object.fromEntries(each(40, (i) => [`/a${i}`, get({ type: "object", properties: { ...around, x: { const: i }, items: list } })])),
    };
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas: { wide } } }) }));
    const kept = each(10_000, (i) => JSON.stringify({ id: String(i), ...Object.fromEntries(each(20, (n) => [`p${n}`, i % 2 === 0 ? n : "wrong"])) }));
    const session: MockSession = { get: () => undefined, set: () => true, delete: () => undefined, next: () => 0, list: () => kept, answered: () => undefined, remember: () => undefined };
    const mock = quick("made", () => openapiPack.mock!(graph, "3.1.0", { seed: 1, invalidStatus: 422, sessions: () => session }), 4000);
    const found = mock.find("GET", "/a");
    assert.ok(found !== undefined && "answer" in found);
    const answer = quick("GET", () => found.answer({ path: "/a", query: "", headers: {}, body: "" }), 5000);
    assert.equal((JSON.parse(answer.body) as { items: unknown[] }).items.length, 1000);
  });

  it("many keys that make a request safe to repeat", async () => {
    const names = each(5000, (i) => `${i}-idempotency-key`);
    const post = { parameters: names.map((name) => ({ name, in: "query", schema: { type: "string" } })), requestBody: json({ type: "object", properties: Object.fromEntries(names.map((name) => [name, { type: "string" }])) }), responses: { 201: { description: "Made", ...json({ type: "object" }) } } };
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { post } } }) }));
    const session: MockSession = { get: () => undefined, set: () => true, delete: () => undefined, next: () => 0, list: () => [], answered: () => undefined, remember: () => undefined };
    const mock = openapiPack.mock!(graph, "3.1.0", { seed: 1, invalidStatus: 422, sessions: () => session });
    const found = mock.find("POST", "/a");
    assert.ok(found !== undefined && "answer" in found);
    const headers = { "content-type": `application/json; x=${"multipart/;boundary=".repeat(3000)}` };
    assert.equal(quick("POST", () => found.answer({ path: "/a", query: "a&".repeat(8000), headers, body: "{}" })).status, 201);
    const boundary = "a".repeat(8000);
    quick("a form", () => found.answer({ path: "/a", query: "", headers: { "content-type": `multipart/${";".repeat(8000)}; boundary=${boundary}` }, body: "a".repeat(5_000_000) }));
  });
});
