import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryHost, type ApiDocs } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";
import { cpuTime, within } from "../../engine/test/cpu-time.ts";

async function docs(spec: object, more: Record<string, object> = {}): Promise<ApiDocs> {
  const uri = "file:///api.json";
  const graph = await openapiPack.assemble(uri, new MemoryHost({ [uri]: JSON.stringify(spec), ...Object.fromEntries(Object.entries(more).map(([k, v]) => [`file:///${k}`, JSON.stringify(v)])) }));
  return (openapiPack.docs as NonNullable<typeof openapiPack.docs>)(graph, openapiPack.version(graph) as string);
}
const info = { title: "Shop", version: "1" };
it("reads an address without an ending as what it has", () => {
  for (const text of ["openapi: 3.1.0\ninfo: { title: A }", '{ "openapi": "3.1.0" }', '\n  {"openapi": "3.1.0"}']) {
    const { doc, diagnostics } = openapiPack.parse(text, "https://a.test/v3/api-docs?group=b");
    assert.deepEqual(diagnostics, [], text);
    assert.equal(openapiPack.version({ entry: doc } as never), "3.1.0", text);
  }
  assert.notDeepEqual(openapiPack.parse("openapi: 3.1.0", "https://a.test/openapi.json").diagnostics, []);
});

const pet = { type: "object", required: ["id"], properties: { id: { type: "integer", description: "The number" }, name: { type: "string", maxLength: 20 } } };
const of = (schema: object, schemas: object = {}, openapi = "3.1.0") => docs({ openapi, info, paths: { "/a": { get: { responses: { 200: { description: "OK", content: { "application/json": { schema } } } } } } }, components: { schemas } });
const shown = async (...args: Parameters<typeof of>) => (await of(...args)).operation(0)?.responses[0]?.media[0]?.schema;

describe("documentation of an API", () => {
  it("says what names mean by the data dictionary, where the API doesn't", async () => {
    const item = { properties: { limit: { type: "integer" }, own: { type: "string", description: "Mine" }, other: { type: "string" } } };
    const schema = { ...item, properties: { ...item.properties, list: { type: "array", items: item }, named: { $ref: "#/components/schemas/Named" }, again: { $ref: "#/components/schemas/Plain" }, limits: { $ref: "#/components/schemas/Plain" } } };
    const parameters = [{ name: "limit", in: "query", schema: { type: "integer" } }, { name: "own", in: "query", description: "Mine" }, { name: "X-Trace", in: "header", schema: { type: "string" } }, { name: "limit", in: "cookie" }];
    const response = { description: "OK", headers: { "x-trace": { schema: { type: "string" } } }, content: { "application/json": { schema } } };
    const spec = { openapi: "3.1.0", info, paths: { "/a": { get: { parameters, responses: { 200: response } } } }, components: { schemas: { Named: { type: "string", description: "Named" }, Plain: { type: "string" } } } };
    const uri = "file:///api.json";
    const graph = await openapiPack.assemble(uri, new MemoryHost({ [uri]: JSON.stringify(spec) }));
    const o = openapiPack.docs?.(graph, "3.1.0", [["property", "limit", "P"], ["query", "limit", "Q"], ["property", "own", "no"], ["query", "own", "no"], ["header", "x-trace", "T"], ["property", "named", "no"], ["property", "limits", "L"]]).operation(0);
    assert.deepEqual(o?.parameters.map((p) => p.about), ["Q", "Mine", "T", undefined]);
    assert.equal(o?.responses[0]?.headers[0]?.about, "T");
    const inBody = o?.responses[0]?.media[0]?.schema?.properties;
    // The same schema below another name doesn't get the meaning too
    assert.deepEqual(inBody?.map((p) => [p.name, p.schema.about]), [["limit", "P"], ["own", "Mine"], ["other", undefined], ["list", undefined], ["named", "Named"], ["again", undefined], ["limits", "L"]]);
    assert.equal(inBody?.[3]?.schema.properties?.[0]?.schema.about, "P");
  });

  it("has meanings before titles, for empty descriptions, and in very large schemas", async () => {
    const uri = "file:///api.json";
    const about = async (limit: object, parameter: object, more = 0) => {
      const properties = { limit, ...Object.fromEntries(Array.from({ length: more }, (_, i) => [`p${i}`, { type: "string" }])) };
      const get = { parameters: [{ name: "limit", in: "query", ...parameter }], responses: { 200: { description: "OK", content: { "application/json": { schema: { properties } } } } } };
      const graph = await openapiPack.assemble(uri, new MemoryHost({ [uri]: JSON.stringify({ openapi: "3.1.0", info, paths: { "/a": { get } } }) }));
      const o = openapiPack.docs?.(graph, "3.1.0", [["property", "limit", "P"], ["query", "limit", "Q"]]).operation(0);
      return [o?.responses[0]?.media[0]?.schema?.properties?.[0]?.schema.about, o?.parameters[0]?.about];
    };
    assert.deepEqual(await about({ title: "Limit" }, { schema: { title: "Limit" } }), ["P", "Q"]);
    assert.deepEqual(await about({ description: " " }, { description: "", schema: {} }), ["P", "Q"]);
    assert.deepEqual(await about({ title: "Limit", description: "Mine" }, { description: "", schema: { title: "Limit", description: "Mine" } }), ["Mine", "Mine"]);
    assert.deepEqual(await about({ type: "integer" }, {}, 2000), ["P", "Q"]);
    assert.deepEqual(await about({ description: "Opens with it" }, {}, 2000), [undefined, "Q"]);
  });

  it("shows what only counts in some cases, and where a $dynamicRef leads", async () => {
    const a = { properties: { a: { type: "string" } } };
    const some = await shown({ type: "object", if: a, then: a, else: a, dependentSchemas: { card: a } });
    assert.deepEqual(some?.variants?.map((v) => [v.how, v.list[0]?.properties?.[0]?.name]), [["If it fits a condition, also", "a"], ["If it doesn't fit a condition, also", "a"], ['With "card", also', "a"]]);
    // Without a condition they say nothing
    assert.equal((await shown({ type: "object", then: a }))?.variants, undefined);
    assert.equal((await shown({ $dynamicRef: "#node" }, { Node: { $dynamicAnchor: "node", type: "object", ...a } }))?.properties?.[0]?.name, "a");
  });

  it("shows conditions next to the items of a list, and what they require or forbid", async () => {
    const pet = { properties: { name: { type: "string" } } };
    const list = await shown({ type: "array", items: pet, if: { minItems: 2 }, then: { description: "Many" } });
    assert.deepEqual([list?.properties?.map((p) => [p.name, p.schema.properties?.[0]?.name]), list?.variants?.length], [[["(each item)", "name"]], 1]);
    for (const choice of [{ oneOf: [{ title: "a" }, { title: "b" }] }, { $dynamicRef: "#t" }]) {
      const both = await shown({ type: "array", items: pet, ...choice }, { A: { $dynamicAnchor: "t" }, B: { $dynamicAnchor: "t" } });
      assert.deepEqual([both?.properties?.map((p) => p.name), both?.variants?.map((v) => v.list.length)], [["(each item)"], [2]]);
    }
    const bank = await shown({ type: "object", properties: { iban: {} }, if: {}, then: { required: ["iban"] }, else: false });
    assert.deepEqual(bank?.variants?.map((v) => [v.list[0]?.type, v.list[0]?.facts]), [["object", ["requires iban"]], ["nothing", ["not allowed"]]]);
  });

  it("shows each schema that a $dynamicRef can mean, and says when there is none", async () => {
    const one = (name: string) => ({ $defs: { T: { $dynamicAnchor: "T", type: "object", properties: { [name]: {} } } } });
    const item = await shown({ $dynamicRef: "#T" }, { Pets: one("pet"), Orders: one("order") });
    assert.equal(item?.properties, undefined);
    assert.deepEqual(item?.variants?.map((v) => [v.how, v.list.map((s) => s.properties?.[0]?.name)]), [["Depending on where it is used, one of", ["pet", "order"]]]);
    const twice = await shown({ allOf: [{ $dynamicRef: "#T" }, { $dynamicRef: "#T" }] }, { Pets: one("pet"), Orders: one("order") });
    assert.deepEqual(twice?.variants?.map((v) => v.list.length), [2]);
    assert.match((await shown({ $dynamicRef: "#gone" }))?.problem ?? "", /"\$dynamicRef": "#gone" leads nowhere/);
  });

  it("keeps the type and texts of a schema next to what is required, closed or missing", async () => {
    const all = [{ type: "array", prefixItems: [{ type: "string" }], items: false }, { required: ["kind"], oneOf: [{ type: "object" }] }, { required: true, enum: ["x"] }, { type: "object", description: "Order", minProperties: 1, $dynamicRef: "#gone" }];
    const [list, choice, value, order] = await Promise.all(all.map((schema) => shown(schema)));
    assert.deepEqual([list?.items, choice?.type, value?.type], [undefined, "one of several", "value"]);
    assert.deepEqual([order?.type, order?.about, order?.facts], ["object", "Order", ["at least 1 properties"]]);
    assert.match(order?.problem ?? "", /leads nowhere, so a part of this is missing/);
  });

  it("stays small when many media types have the same many choices", async () => {
    const schemas = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`S${i}`, { $dynamicAnchor: "t", type: "string" }]));
    for (const schema of [{ $dynamicRef: "#t" }, { $ref: "#/components/schemas/All" }]) {
      const content = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`text/v${i}`, { schema }]));
      const api = await docs({ openapi: "3.1.0", info, paths: { "/a": { get: { responses: { 200: { description: "OK", content } } } } }, components: { schemas: { ...schemas, All: { oneOf: Object.keys(schemas).map((name) => ({ title: name })) } } } });
      assert.ok(JSON.stringify(api.operation(0)).length < 10_000_000);
    }
  });

  it("doesn't call something missing that isn't shown anyway", async () => {
    const gone = { $ref: "#/components/x/Gone" };
    const of = (openapi: string) => docs({ openapi, info, paths: { "x-a": gone, "/a": { get: { responses: { 200: { description: "OK" }, "x-internal": gone } } } }, webhooks: { "x-sold": gone } });
    const [three, later] = [await of("3.0.3"), await of("3.1.0")];
    const schema = { type: "object", if: {}, then: { required: ["a"] }, dependentSchemas: { b: {} } };
    const conditions = async (openapi: string) => (await docs({ openapi, info, paths: { "/a": { get: { responses: { 200: { description: "OK", content: { "application/json": { schema } } } } } } } })).operation(0)?.responses[0]?.media[0]?.schema?.variants?.length;
    assert.deepEqual([await conditions("3.0.3"), await conditions("3.1.0")], [undefined, 2]);
    assert.deepEqual([three.overview().lost, three.operation(0)?.lost, later.overview().lost], [undefined, undefined, ["x-sold"]]);
  });

  it("says which references lead nowhere, as what is behind them is missing", async () => {
    const gone = (name: string) => ({ $ref: `#/components/x/${name}` });
    const responses = { 200: { description: "OK", headers: { "X-A": gone("header") }, content: { "application/json": gone("media") } }, 400: gone("answer"), 404: { $ref: "#/components/responses/Shared" } };
    const api = await docs({ openapi: "3.2.0", info, paths: { "/a": { parameters: [gone("shared")], post: { parameters: [gone("parameter")], requestBody: gone("body"), responses } }, "/b": gone("path"), "/c": { get: { responses: { 200: { description: "OK" } } } } }, components: { responses: { Shared: { description: "x", headers: { "X-B": gone("inside") } } } } });
    assert.deepEqual(api.operation(0)?.lost, ["parameter", "shared", "body", "media", "header", "answer", "inside"].map((name) => gone(name).$ref));
    assert.deepEqual([api.operation(1)?.lost, api.overview().lost], [undefined, ["/b"]]);
  });

  it("lists what is in a few large answers, and says everything about the others but that", async () => {
    const large = { type: "object", description: "Many", properties: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`p${i}`, { type: "string" }])) };
    const content = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`application/v${i}+json`, { schema: { $ref: "#/components/schemas/Large" } }]));
    const last = { description: "Down", headers: { "Retry-After": { schema: { type: "integer", minimum: 1, maximum: 60 } } }, content: { "text/plain": { schema: { type: "string", enum: ["down", "busy"] } }, "application/json": { schema: { $ref: "#/components/schemas/Large" } } } };
    const responses = { ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`${400 + i}`, { description: "x", content }])), 500: last };
    const api = await docs({ openapi: "3.1.0", info, paths: { "/a": { get: { responses } } }, components: { schemas: { Large: large } } });
    const all = api.operation(0)?.responses ?? [];
    assert.equal(all[0]?.media[0]?.schema?.properties?.length, 1000);
    const [text, body] = all.at(-1)?.media.map((m) => m.schema) ?? [];
    assert.deepEqual([all.at(-1)?.headers[0]?.schema?.facts.length, text?.values, text?.more], [1, ['"down"', '"busy"'], undefined]);
    assert.deepEqual([body?.about, body?.properties], ["Many", undefined]);
    assert.equal(api.schema(body?.more ?? "")?.properties?.length, 1000);
  });

  it("names the definition of a schema, and of what a list has", async () => {
    const ref = { $ref: "#/components/schemas/Pet" };
    const properties = { one: ref, all: { type: "array", items: { type: "array", items: ref } }, own: { type: "string" }, state: { $ref: "#/components/schemas/State" } };
    const d = await docs({ openapi: "3.1.0", info, paths: { "/a": { get: { responses: { 200: { description: "OK", content: { "application/json": { schema: { type: "object", properties } } } } } } } }, components: { schemas: { Pet: { type: "object" }, State: { type: "string" } } } });
    const shown = d.operation(0)?.responses[0]?.media[0]?.schema?.properties ?? [];
    assert.deepEqual(shown.map((p) => [p.name, p.schema.type, p.schema.from?.name, p.schema.from?.pointer.join("/")]), [["one", "Pet", "Pet", "components/schemas/Pet"], ["all", "array of array of Pet", "Pet", "components/schemas/Pet"], ["own", "string", undefined, undefined], ["state", "string", "State", "components/schemas/State"]]);
  });

  it("is the same for Swagger 2.0 and every version of OpenAPI", async () => {
    const three = (openapi: string) => ({
      openapi,
      info,
      servers: [{ url: "https://{env}.shop.test/v1", variables: { env: { default: "api" } } }],
      tags: [{ name: "pets", description: "All *pets*" }],
      paths: { "/pets/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } }], put: { tags: ["pets"], operationId: "putPet", summary: "Change a pet", deprecated: true, security: [{ key: [] }], requestBody: { required: true, description: "The pet", content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } }, responses: { 200: { description: "OK", content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } }, 404: { description: "No such pet" } } } } },
      components: { schemas: { Pet: pet }, securitySchemes: { key: { type: "apiKey", in: "header", name: "X-Key" } } },
    });
    const two = {
      swagger: "2.0",
      info,
      host: "api.shop.test",
      basePath: "/v1",
      tags: [{ name: "pets", description: "All *pets*" }],
      paths: { "/pets/{id}": { parameters: [{ name: "id", in: "path", required: true, type: "integer", minimum: 1 }], put: { tags: ["pets"], operationId: "putPet", summary: "Change a pet", deprecated: true, security: [{ key: [] }], parameters: [{ name: "pet", in: "body", required: true, description: "The pet", schema: { $ref: "#/definitions/Pet" } }], responses: { 200: { description: "OK", schema: { $ref: "#/definitions/Pet" } }, 404: { description: "No such pet" } } } } },
      definitions: { Pet: pet },
      securityDefinitions: { key: { type: "apiKey", in: "header", name: "X-Key" } },
    };
    for (const spec of [two, ...["3.0.0", "3.0.4", "3.1.0", "3.1.2", "3.2.0"].map(three)]) {
      const d = await docs(spec);
      const from = { name: "Pet", uri: "file:///api.json", pointer: [...("swagger" in spec ? ["definitions"] : ["components", "schemas"]), "Pet"] };
      const schema = { type: "Pet", from, facts: [], properties: [{ name: "id", required: true, schema: { type: "integer", about: "The number", facts: [] } }, { name: "name", required: false, schema: { type: "string", facts: ["at most 20 characters"] } }] };
      const { format, ...overview } = d.overview();
      const entry = { method: "PUT", path: "/pets/{id}", title: "Change a pet", deprecated: true, webhook: false };
      const how = 'API key in the header "X-Key"';
      assert.equal(format, "swagger" in spec ? "Swagger 2.0" : `OpenAPI ${spec.openapi}`);
      assert.deepEqual(overview, { title: "Shop", version: "1", servers: [{ url: "https://api.shop.test/v1" }], security: [{ name: "key", how }], groups: [{ name: "pets", about: "All *pets*", operations: [0] }], operations: [entry] }, format);
      assert.deepEqual(d.operation(0), {
        ...entry,
        id: "putPet",
        security: [[{ name: "key", how, scopes: [] }]],
        parameters: [{ name: "id", in: "path", required: true, deprecated: false, schema: { type: "integer", facts: ["at least 1"] } }],
        body: { required: true, about: "The pet", media: [{ type: "application/json", schema }] },
        responses: [{ name: "200", about: "OK", headers: [], media: [{ type: "application/json", schema }] }, { name: "404", about: "No such pet", headers: [], media: [] }],
      }, format);
    }
  });

  it("says whom to ask, and what is allowed", async () => {
    const all = { ...info, contact: { name: "Us", url: "https://a.test/help", email: "us@a.test" }, license: { name: "MIT", url: "https://a.test/mit" }, termsOfService: "https://a.test/terms" };
    for (const version of [{ openapi: "3.1.0" }, { swagger: "2.0" }]) {
      const { contact, license, terms, more } = (await docs({ ...version, info: all, paths: {}, externalDocs: { url: "https://a.test/wiki", description: "Wiki" } })).overview();
      assert.deepEqual({ contact, license, terms, more }, { contact: all.contact, license: all.license, terms: all.termsOfService, more: { url: "https://a.test/wiki", about: "Wiki" } });
      const none = (await docs({ ...version, info: { ...info, contact: {}, license: { url: "x" }, termsOfService: 1 }, paths: {}, externalDocs: [] })).overview();
      assert.deepEqual(Object.keys(none).filter((k) => ["contact", "license", "terms", "more"].includes(k)), []);
    }
  });

  it("knows where an operation is written, also in a file of its own", async () => {
    const d = await docs({ openapi: "3.1.0", info, paths: { "/a": { get: { responses: {} } }, "/b": { $ref: "b.json" } } }, { "b.json": { post: { responses: {} } } });
    assert.deepEqual(d.writtenAt(0), [{ uri: "file:///api.json", pointer: ["paths", "/a", "get"] }, { uri: "file:///api.json", pointer: ["paths", "/a"] }, { uri: "file:///api.json", pointer: ["paths", "/a"] }]);
    assert.deepEqual(d.writtenAt(1), [{ uri: "file:///b.json", pointer: ["post"] }, { uri: "file:///b.json", pointer: [] }, { uri: "file:///api.json", pointer: ["paths", "/b"] }]);
    assert.deepEqual(d.writtenAt(2), []);
  });

  it("puts allOf together, and names choices and nulls", async () => {
    const s = await shown({ $ref: "#/components/schemas/Dog" }, { Pet: pet, Dog: { allOf: [{ $ref: "#/components/schemas/Pet" }, { properties: { size: { enum: ["s", "l"] } }, required: ["size"] }] } });
    assert.equal(s?.type, "Dog");
    assert.deepEqual(s?.properties?.map((p) => [p.name, p.required]), [["id", true], ["name", false], ["size", true]]);
    assert.deepEqual(s?.properties?.[2]?.schema.values, ['"s"', '"l"']);
    const choice = await shown({ oneOf: [{ $ref: "#/components/schemas/Pet" }, { type: "string" }, { type: "null" }] }, { Pet: pet });
    assert.deepEqual([choice?.type, choice?.variants?.map((c) => [c.how, c.list.map((v) => v.type)])], ["one of several or null", [["One of", ["Pet", "string"]]]]);
    assert.equal((await shown({ type: "array", items: { type: "array", items: { type: "string", nullable: true } } }, {}, "3.0.3"))?.type, "array of array of string or null");
  });

  it("says what the items of a list can be, also by their position", async () => {
    assert.deepEqual(await shown({ type: "array", maxItems: 3, items: { type: "string", description: "A state", enum: ["open", "sold"] } }), { type: "array of string", facts: ["at most 3 items"], items: { type: "string", about: "A state", facts: [], values: ['"open"', '"sold"'] } });
    assert.equal((await shown({ type: "array", items: { type: "array", items: { type: "string", format: "uuid" } } }))?.items?.items?.facts[0], "uuid");
    assert.equal((await shown({ type: "array", items: { type: "string" } }))?.items, undefined);
    const point = await shown({ type: "array", prefixItems: [{ type: "number" }, { type: "string", enum: ["m", "km"] }], items: false, minItems: 1 });
    assert.deepEqual([point?.type, point?.properties?.map((p) => [p.name, p.required, p.schema.type])], ["[number, string]", [["[0]", true, "number"], ["[1]", false, "string"]]]);
    const open = await shown({ prefixItems: [{ type: "number" }], items: { type: "boolean" } });
    assert.deepEqual([open?.type, open?.properties?.map((p) => p.name)], ["[number, …]", ["[0]", "(each further item)"]]);
  });

  it("has every choice, however many there are", async () => {
    const both = await shown({ allOf: [{ oneOf: [{ title: "Card", type: "object" }, { type: "string" }] }, { anyOf: [{ type: "integer" }, { type: "boolean" }] }] });
    assert.deepEqual(both?.variants?.map((c) => [c.how, c.list.length]), [["One of", 2], ["Any of", 2]]);
    const properties = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, { type: "string" }]));
    const d = await of({ properties, oneOf: Array.from({ length: 310 }, (_, i) => ({ type: "object", properties: { [`only${i}`]: { type: "string" } } })) });
    const many = d.operation(0)?.responses[0]?.media[0]?.schema;
    assert.deepEqual([many?.properties?.length, many?.variants?.[0]?.list.length], [200, 310]);
    assert.equal(d.schema(many?.variants?.[0]?.list[309]?.more ?? "")?.properties?.[0]?.name, "only309");
  });

  it("has the servers of an operation, and names that start with x-", async () => {
    const at = (url: string) => [{ url }];
    const d = await docs({ openapi: "3.1.0", info, servers: at("https://api.test"), paths: { "/a": { servers: at("https://path.test"), get: { responses: {} }, post: { servers: [{ url: "https://up.test:{port}", variables: { port: { default: 8080 } } }], responses: {} } }, "/b": { get: { responses: {} } }, "x-c": {} }, webhooks: { "x-sold": { post: { responses: {} } } }, components: { securitySchemes: { "x-api-key": { type: "apiKey", in: "header", name: "x-api-key" } } } });
    assert.deepEqual([0, 1, 2].map((i) => d.operation(i)?.servers?.[0]?.url), ["https://path.test", "https://up.test:8080", undefined]);
    assert.deepEqual(d.overview().security.map((s) => s.name), ["x-api-key"]);
    assert.deepEqual(d.overview().operations.map((o) => o.path), ["/a", "/a", "/b", "x-sold"]);
  });

  it("opens schemas that contain themselves level by level", async () => {
    const d = await of({ $ref: "#/components/schemas/Node" }, { Node: { type: "object", properties: { next: { $ref: "#/components/schemas/Node" }, all: { type: "array", items: { $ref: "#/components/schemas/Node" } } } } });
    let s = d.operation(0)?.responses[0]?.media[0]?.schema;
    for (let i = 0; i < 20; i++) {
      const next: typeof s = s?.properties?.[i % 2]?.schema;
      s = next?.more === undefined ? next : { ...next, ...d.schema(next.more) };
      assert.ok(s?.properties !== undefined || s?.more !== undefined, `level ${i}`);
    }
    assert.equal(d.schema("file:///api.json#/info"), undefined);
  });

  it("says what is missing, and has webhooks and files of their own", async () => {
    assert.match((await shown({ $ref: "#/components/schemas/Gone" }))?.problem ?? "", /Gone" leads nowhere/);
    const d = await docs({ openapi: "3.1.0", info, webhooks: { sold: { post: { requestBody: { content: { "application/json": { schema: { $ref: "pet.json" } } } }, responses: {} } } }, paths: { "/a": { get: { responses: {} } } } }, { "pet.json": pet });
    assert.deepEqual(d.overview().groups, [{ name: "", operations: [0] }, { name: "Webhooks", operations: [1] }]);
    const hook = d.operation(1);
    assert.deepEqual([hook?.webhook, hook?.path, hook?.body?.media[0]?.schema?.type], [true, "sold", "pet"]);
    assert.equal(d.operation(2), undefined);
  });

  it("stays fast and small with hostile schemas", async () => {
    // Each level refers to the next one twice, in every way that there is
    const schemas = Object.fromEntries(Array.from({ length: 300 }, (_, i) => {
      const next = { $ref: `#/components/schemas/S${(i + 1) % 300}` };
      return [`S${i}`, { allOf: [next, next], oneOf: [next, next], anyOf: [next], items: next, additionalProperties: next, properties: Object.fromEntries(Array.from({ length: 50 }, (_, k) => [`p${i}-${k}`, next])) }];
    }));
    const start = cpuTime();
    const s = await shown({ $ref: "#/components/schemas/S0" }, schemas);
    within(cpuTime() - start, 5000);
    assert.ok(JSON.stringify(s).length < 5_000_000, String(JSON.stringify(s).length));
    let deep: object = { type: "string" };
    for (let i = 0; i < 900; i++) deep = { type: "array", items: deep };
    assert.match((await shown(deep))?.type ?? "", /^array of array/);
  });
});

it("shows what a reference relative to an $id leads to", async () => {
  const Pet = { $id: "https://x.example/schemas/pet", type: "object", properties: { size: { $ref: "size" } } };
  const schema = await shown({ $ref: "#/components/schemas/Pet" }, { Pet, Size: { $id: "https://x.example/schemas/size", type: "integer", description: "In centimetres" } });
  assert.match(JSON.stringify(schema), /In centimetres/);
});
