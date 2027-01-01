/** `require`: what operations have to have, for which of them, and where it is found. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { check, loadConfig, MemoryHost, requireRule } from "@apiward/engine";
import { graphqlPack } from "@apiward/format-graphql";
import { openapiPack } from "@apiward/format-openapi";
import { folder } from "./folder.ts";


const text = { type: "string" };
const responses = { 200: { description: "OK" } };
const api = (paths: object, components: object = {}) => ({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components });
const header = (name: string) => ({ name, in: "header", schema: text });
const json = (schema: object, more: object = {}) => ({ description: "x", content: { "application/json": { schema } }, ...more });
const errors = (config: string) => loadConfig(config, "mem:///.apiward.yaml").errors.map((e) => e.message);

async function issues(require: string, description: object, id = "shop") {
  const { config, errors } = loadConfig(`extends: []\nrequire:\n${require}`, "mem:///.apiward.yaml");
  assert.ok(config?.require !== undefined, errors.map((e) => e.message).join("\n"));
  const host = new MemoryHost({ "mem:///a.json": JSON.stringify(description) });
  const result = await check([{ id, entry: "mem:///a.json" }], { packs: [openapiPack], host, rules: [requireRule(config.require, [openapiPack])] });
  return result.issues.filter((i) => i.ruleId === "apiward/required");
}
const found = async (...args: Parameters<typeof issues>) => (await issues(...args)).map((i) => `${i.severity} ${i.message}`);

describe("what every operation needs", () => {
  it("can be a parameter, of the operation or its path, except for some", async () => {
    const shop = api({
      "/health": { get: { responses } },
      "/own": { get: { parameters: [header("x-request-id")], responses } },
      "/path": { parameters: [{ $ref: "#/components/parameters/Id" }], get: { responses }, post: { responses } },
      "/none": { get: { parameters: [{ name: "X-Request-Id", in: "query", schema: text }], responses } },
    }, { parameters: { Id: header("X-Request-Id") } });
    const all = await issues("  tracing: { except: { paths: [/health] }, header: [X-Request-Id] }\n", shop);
    assert.deepEqual(all.map((i) => [i.location.pointer, i.severity, i.message]), [["/paths/~1none/get", "error", "GET /none needs the header X-Request-Id, as require.tracing says"]]);
    assert.deepEqual(await found("  q: { only: { paths: [/own, /none] }, query: [X-Request-Id, limit], message: We page }\n", shop), [
      ...["/own needs the query parameter X-Request-Id", "/own needs the query parameter limit", "/none needs the query parameter limit"].map((m) => `error GET ${m}, as require.q says: We page`),
    ]);
  });

  it("is for the operations that fit the filters, and several entries can count", async () => {
    const shop = api({ "/a": { get: { tags: ["list"], responses }, post: { tags: ["list"], responses } }, "/b": { get: { responses } } });
    const entries = "  one: { only: { methods: [get], tags: [list, other] }, field: [x-owner], severity: warn }\n  two: { except: { methods: [GET] }, field: [x-owner] }\n  off: { field: [x-no], severity: off }\n";
    assert.deepEqual(await found(entries, shop), ["warn GET /a needs the field x-owner, as require.one says", "error POST /a needs the field x-owner, as require.two says"]);
    const named = "  one: { only: { apis: ['*-internal'] }, field: [x-owner] }\n";
    assert.deepEqual([(await found(named, shop)).length, (await found(named, shop, "shop-internal")).length], [0, 3]);
    // Both filters of `except` have to fit
    assert.equal((await found("  one: { except: { methods: [GET], tags: [list] }, field: [x-owner] }\n", shop)).length, 2);
  });

  it("can be a field that isn't empty", async () => {
    const shop = api({ "/a": { get: { summary: " ", tags: [], deprecated: false, "x-owner": { team: "a" }, responses } } });
    assert.deepEqual(await found("  f: { field: [summary, tags, deprecated, x-owner, operationId] }\n", shop), ["operationId", "summary", "tags"].map((f) => `error GET /a needs the field ${f}, as require.f says`));
  });

  it("can be a property of the request, wherever the schema has it", async () => {
    const schemas = {
      Base: { properties: { code: text } },
      All: { allOf: [{ $ref: "#/components/schemas/Base" }, { properties: { x: text } }] },
      Half: { oneOf: [{ $ref: "#/components/schemas/Base" }, { properties: { x: text } }] },
      Both: { anyOf: [{ $ref: "#/components/schemas/Base" }, { $ref: "#/components/schemas/All" }] },
      Beside: { $ref: "#/components/schemas/Half", properties: { code: text } },
      Loop: { allOf: [{ $ref: "#/components/schemas/Loop" }] },
      List: { type: "array", items: { $ref: "#/components/schemas/All" } },
    };
    const post = (schema: object) => ({ post: { requestBody: json(schema), responses } });
    const shop = api({
      ...Object.fromEntries(Object.keys(schemas).map((name) => [`/${name}`, post({ $ref: `#/components/schemas/${name}` })])),
      "/image": { post: { requestBody: { content: { "image/png": { schema: text } } }, responses } },
      "/get": { get: { responses } },
    }, { schemas });
    assert.deepEqual((await issues("  e: { property: [code] }\n", shop)).map((i) => [i.location.pointer, i.message]), [["/paths/~1Half/post/requestBody", "The request of POST /Half needs the property code, as require.e says"], ["/paths/~1Loop/post/requestBody", "The request of POST /Loop needs the property code, as require.e says"]]);
  });

  it("can be a property or a header of some answers, once if operations share them", async () => {
    const shared = { $ref: "#/components/responses/Error" };
    const shop = api({
      "/a": { get: { responses: { ...responses, 404: shared, "5XX": json({ properties: { code: text } }, { headers: { "x-id": { schema: text } } }) } } },
      "/b": { get: { responses: { 400: shared, default: json({}) } } },
      "/c": { get: { responses: { 204: { description: "None" } } } },
    }, { responses: { Error: json({ properties: { message: text } }) } });
    const all = await issues("  e: { responses: [4XX, 5xx], property: [code], responseHeader: [X-Id] }\n", shop);
    assert.deepEqual(all.map((i) => [i.location.pointer, i.message]), [
      ["/components/responses/Error", "The answer Error needs the header X-Id, as require.e says"], ["/components/responses/Error", "The answer Error needs the property code, as require.e says"],
    ].sort((a, b) => ((all[0]?.message ?? "") === a[1] ? -1 : (all[0]?.message ?? "") === b[1] ? 1 : 0)));
    assert.deepEqual(await found("  e: { responses: [default], property: [code] }\n", shop), ["error The answer default of GET /b needs the property code, as require.e says"]);
    // 5XX describes a 503 that has no answer of its own
    assert.deepEqual(await found("  e: { responses: [503], property: [x] }\n", shop), ["error The answer 5XX of GET /a needs the property x, as require.e says"]);
    assert.deepEqual(await found("  e: { responses: [503], property: [x] }\n", api({ "/a": { get: { responses: { 503: json({ properties: { x: text } }), "5XX": json({}) } } } })), []);
    assert.deepEqual(await found("  e: { responses: [404], property: [x] }\n", api({ "/a": { get: { responses: { 404: { $ref: "https://x.example.com/common.json#/NotFound" }, "4XX": json({}) } } } })), []);
    assert.deepEqual(await found("  e: { only: { paths: [/c] }, responseHeader: [X-Id] }\n", shop), ["error The answer 204 of GET /c needs the header X-Id, as require.e says"]);
  });

  it("only reports what is surely missing in a schema", async () => {
    const code = { type: "object", properties: { code: text } };
    const schemas = {
      Nullable: { anyOf: [code, { type: "null" }] },
      Enum: { anyOf: [code, { enum: [null] }] },
      Const: { anyOf: [code, { const: null }] },
      Circle: { oneOf: [code, { type: "array", items: { $ref: "#/components/schemas/Circle" } }] },
      Remote: { $ref: "https://schemas.example.com/common.json#/Error" },
      A: { allOf: [{ $ref: "#/components/schemas/B" }, code] },
      B: { allOf: [{ oneOf: [{ $ref: "#/components/schemas/A" }, code] }] },
      Text: text,
      Number: { oneOf: [{ type: "number" }, text] },
    };
    const paths = (names: string[]) => Object.fromEntries(names.map((n) => [`/${n}`, { post: { requestBody: json({ $ref: `#/components/schemas/${n}` }), responses } }]));
    const require = "  e: { property: [code] }\n";
    assert.deepEqual(await found(require, api(paths(Object.keys(schemas)), { schemas })), ["Text", "Number"].map((n) => `error The request of POST /${n} needs the property code, as require.e says`));
    assert.deepEqual(await found(require, api(paths(["B", "A"]), { schemas })), []);
    // Without a schema, nobody says that it is there
    const bodies = { "/none": { "application/json": {} }, "/xml": { "application/problem+xml": { schema: { properties: {} } } }, "/svg": { "image/svg+xml": {} } };
    assert.deepEqual((await found(require, api(Object.fromEntries(Object.entries(bodies).map(([path, content]) => [path, { post: { requestBody: { content }, responses } }]))))).map((m) => m.split(" ")[5]), ["/none", "/xml"]);
  });

  it("doesn't report a parameter that can be in a file it can't read, or that OpenAPI 3 ignores", async () => {
    const shop = api({ "/a": { get: { parameters: [{ $ref: "https://schemas.example.com/common.json#/Id" }], responses } }, "/b": { get: { responses } } });
    assert.deepEqual(await found("  e: { header: [X-Id] }\n", shop), ["error GET /b needs the header X-Id, as require.e says"]);
    assert.deepEqual(await found("  e: { header: [Authorization], severity: warn }\n", shop), ["warn require can't be checked everywhere: OpenAPI 3 ignores a header parameter called Authorization; access says which operations need credentials"]);
    const old = { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { parameters: [{ name: "Authorization", in: "header", type: "string" }], responses } }, "/b": { get: { responses } } } };
    assert.deepEqual(await found("  e: { header: [Authorization] }\n", old), ["error GET /b needs the header Authorization, as require.e says"]);
  });

  it("reads all places where a schema can have a property", async () => {
    const code = { type: "object", properties: { code: text } };
    const of = async (content: object, version = "3.1.0") => (await found("  e: { responses: [200], property: [code] }\n", { ...api({ "/a": { get: { responses: { 200: { description: "x", content } } } } }, { schemas: { C: code, D: { type: "object" } } }), openapi: version })).length;
    const inJson = (schema: object) => of({ "application/json": { schema } });
    assert.equal(await inJson({ type: "array", prefixItems: [code] }), 0);
    assert.equal(await inJson({ type: "array", prefixItems: [code, { type: "object" }] }), 1);
    assert.equal(await inJson({ $dynamicRef: "#/components/schemas/C" }), 0);
    assert.equal(await inJson({ type: "object", if: { required: ["a"] }, then: code }), 0);
    assert.equal(await inJson({ type: "object", if: { required: ["a"] }, then: { required: ["b"] } }), 1);
    assert.equal(await inJson({ type: "object", dependentSchemas: { a: code } }), 0);
    assert.equal(await inJson({ type: "object", required: ["code"] }), 0);
    assert.equal(await inJson({ type: "object", patternProperties: { "^(code|message)$": text } }), 0);
    assert.equal(await inJson({ type: "object", patternProperties: { "^x-": text } }), 1);
    assert.equal(await inJson({ type: "object", patternProperties: { "(": text } }), 0);
    // A list or one of its items
    assert.equal(await inJson({ type: ["array", "object"], items: code }), 1);
    assert.equal(await inJson({ ...code, type: ["array", "object"], items: { type: "object" } }), 1);
    assert.equal(await inJson({ properties: { code: text }, type: ["array", "object"], items: code }), 0);
    // Before 3.1, what is next to a $ref is ignored
    const beside = { "application/json": { schema: { $ref: "#/components/schemas/D", properties: { code: text } } } };
    assert.deepEqual([await of(beside), await of(beside, "3.0.3")], [0, 1]);
    for (const type of ["jsonl", "x-ndjson", "x-jsonlines"]) assert.equal(await of({ [`application/${type}`]: { itemSchema: { type: "object" } } }, "3.2.0"), 1);
    // OpenAPI 3.2 describes the items of a stream
    assert.equal(await of({ "application/json-seq": { itemSchema: code } }, "3.2.0"), 0);
    assert.equal(await of({ "application/json-seq": { itemSchema: { type: "object" } } }, "3.2.0"), 1);
    assert.equal(await of({ "application/vnd.acme.error.json": { schema: { type: "object" } } }), 1);
    for (const type of ["application/vnd.acme.json+zip", "text/csv; schema=orders.json"]) assert.equal(await of({ [type]: { schema: { type: "string" } } }), 0);
    for (const type of ["application/json; charset=utf-8", "application/problem+json", "application/json-patch+json", "text/xml;charset=utf-8"]) assert.equal(await of({ [type]: { schema: { type: "object" } } }), 1);
    // A file
    assert.equal(await of({ "*/*": { schema: { type: "string", format: "binary" } } }), 0);
    assert.equal(await of({ "*/*": { schema: { type: "object" } } }), 1);
  });

  it("knows the parameters of a whole query, and a path that is partly in another file", async () => {
    const q = (names: string[]) => ({ in: "querystring", name: "q", content: { "application/x-www-form-urlencoded": { schema: { type: "object", properties: Object.fromEntries(names.map((n) => [n, text])) } } } });
    const shop = { ...api({ "/a": { get: { parameters: [q(["limit"])], responses } }, "/b": { get: { parameters: [q(["page"])], responses } } }), openapi: "3.2.0" };
    assert.deepEqual(await found("  e: { query: [limit] }\n", shop), ["error GET /b needs the query parameter limit, as require.e says"]);
    assert.deepEqual(await found("  e: { header: [X-Id] }\n", api({ "/a": { $ref: "https://x.example.com/p.json", get: { responses } } })), ["error require can't be checked everywhere: the $ref of some paths can't be read"]);
    for (const more of [{}, { get: { responses } }]) assert.deepEqual(await found("  e: { header: [X-Id] }\n", api({ "/a": { $ref: "#/components/pathItems/X", ...more } }, { pathItems: { X: { $ref: "https://x.example.com/p.json" } } })), ["error require can't be checked everywhere: the $ref of some paths can't be read"]);
    // Only an entry that can be about the path
    const remote = api({ "/a": { $ref: "https://x.example.com/p.json" }, "/b": { get: { responses } } });
    assert.deepEqual(await found("  e: { only: { paths: [/b] }, field: [responses] }\n  f: { except: { paths: [/a] }, field: [responses] }\n", remote), []);
    assert.deepEqual(await found("  e: { only: { paths: [/a] }, field: [x-owner], severity: warn }\n  f: { only: { paths: [/b] }, field: [responses] }\n", remote), ["warn require can't be checked everywhere: the $ref of some paths can't be read"]);
  });

  it("leaves out what has no names in Swagger 2.0", async () => {
    const answer = { 200: { description: "x", schema: { type: "string" } } };
    const old = (top: object, own: object) => ({ swagger: "2.0", info: { title: "A", version: "1" }, ...top, paths: { "/a": { get: { ...own, responses: answer } } } });
    const count = async (top: object, own: object) => (await found("  e: { responses: [200], property: [code] }\n", old(top, own))).length;
    assert.equal(await count({}, { produces: ["image/png"] }), 0);
    assert.equal(await count({ produces: ["image/png"] }, {}), 0);
    assert.equal(await count({ produces: ["image/png"] }, { produces: ["application/json"] }), 1);
    assert.equal(await count({}, {}), 1);
  });

  it("says what it can't check with the severity of the entry that asks", async () => {
    const shop = api({ "/a": { get: { operationId: "a", responses } } });
    const ignored = "require can't be checked everywhere: OpenAPI 3 ignores a header parameter called Authorization; access says which operations need credentials";
    assert.deepEqual(await found("  a: { header: [Authorization], severity: info }\n  b: { field: [operationId] }\n", shop), [`info ${ignored}`]);
    assert.deepEqual(await found("  a: { header: [Authorization], severity: info }\n  b: { header: [Authorization], severity: warn }\n", shop), [`warn ${ignored}`]);
    assert.deepEqual(await found("  a: { header: [Authorization], severity: off }\n", shop), []);
  });

  it("reads Swagger 2.0", async () => {
    const old = { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/a": { post: { parameters: [{ name: "b", in: "body", schema: { properties: { x: text } } }, { name: "X-Id", in: "header", type: "string" }], responses: { 400: { description: "No", schema: { properties: { code: text } }, headers: { "X-Id": { type: "string" } } } } } }, "/f": { post: { parameters: [{ name: "x", in: "formData", type: "string" }], responses: { 400: { description: "No", schema: { type: "file" } } } } } } };
    assert.deepEqual(await found("  a: { header: [x-id], property: [x] }\n  b: { responses: [400], property: [code], responseHeader: [x-id] }\n", old), ["error POST /f needs the header x-id, as require.a says", "error The answer 400 of POST /f needs the header x-id, as require.b says"]);
  });

  it("reports a path if several share its operations, as each can need something else", async () => {
    const shop = api({ "/a": { $ref: "#/components/pathItems/X" }, "/b": { $ref: "#/components/pathItems/X" } }, { pathItems: { X: { get: { responses } } } });
    assert.deepEqual((await issues("  o: { except: { paths: [/a] }, field: [x-owner] }\n", shop)).map((i) => i.location.pointer), ["/paths/~1b"]);
  });

  it("is for webhooks and callbacks if the entry says so", async () => {
    const paid = { "{$request.body#/url}": { post: { callbacks: { inner: { "https://x.example": { put: { responses } } } }, responses } }, "x-note": { post: {} } };
    const shop = {
      ...api({
        "/orders": { post: { callbacks: { paid: { $ref: "#/components/callbacks/Paid" } }, responses } },
        "/refunds": { post: { callbacks: { refunded: { $ref: "#/components/callbacks/Paid" }, lost: { $ref: "https://other.example/c.json" } }, responses } },
      }, { callbacks: { Paid: paid } }),
      webhooks: { orderShipped: { post: { parameters: [header("X-Signature")], responses } }, orderLost: { post: { responses } } },
    };
    const needs = (more: string) => found(`  signed: { ${more}header: [X-Signature] }\n`, shop);
    const says = (who: string) => `error ${who} needs the header X-Signature, as require.signed says`;
    assert.deepEqual(await needs(""), [says("POST /orders"), says("POST /refunds")]);
    assert.deepEqual(await needs("in: [webhooks], "), [says("POST webhook orderLost")]);
    assert.deepEqual(await needs("in: [webhooks], except: { paths: [/orderLost] }, "), []);
    // Once, also if several operations have it
    const unread = "error require can't be checked everywhere: the $ref of some callbacks can't be read";
    assert.deepEqual((await needs("in: [callbacks], ")).sort(), [says("POST callback paid"), says("PUT callback inner"), unread].sort());
    assert.equal((await needs("in: [paths, webhooks, callbacks], ")).length, 6);
    // At its own place
    const [lost] = await issues("  signed: { in: [webhooks], header: [X-Signature] }\n", shop);
    assert.equal(lost?.location.pointer, "/webhooks/orderLost/post");
    // OpenAPI 3.0 has no webhooks
    assert.deepEqual(await found("  signed: { in: [webhooks], header: [X-Signature] }\n", { ...shop, openapi: "3.0.3" }), []);
  });

  it("can ask for required parameters", async () => {
    const trace = (more: object) => ({ ...header("X-Trace"), ...more });
    const shop = api({
      "/yes": { get: { parameters: [trace({ required: true })], responses } },
      "/no": { get: { parameters: [trace({})], responses } },
      "/own": { parameters: [trace({ required: true })], get: { parameters: [trace({ required: false })], responses } },
      "/path": { parameters: [trace({ required: true })], get: { responses } },
      "/none": { get: { responses } },
    });
    const optional = (path: string) => `error GET ${path} needs the header X-Trace to be required, not optional, as require.t says`;
    assert.deepEqual(await found("  t: { required: true, header: [X-Trace] }\n", shop), [optional("/no"), optional("/own"), "error GET /none needs the header X-Trace, as require.t says"]);
    assert.equal((await found("  t: { header: [X-Trace] }\n", shop)).length, 1);
    assert.deepEqual(errors("require: { a: { required: true, field: [x-owner] } }\n"), ["require.a.required: this is about header, query or cookie, and none of them is there"]);
    assert.equal(errors("require: { a: { in: [hooks], field: [x-owner] } }\n").length, 1);
  });

  it("knows each name of a shared callback, and says what it can't look at", async () => {
    const callbacks = (name: string) => ({ post: { callbacks: { [name]: { $ref: "#/components/callbacks/Paid" } }, responses } });
    const shop = api({ "/orders": callbacks("paid"), "/refunds": callbacks("refunded") }, { callbacks: { Paid: { "{$url}": { post: { responses } } } } });
    const signed = (more: string) => found(`  signed: { in: [callbacks], ${more}header: [X-Signature] }\n`, shop);
    const says = (name: string) => `error POST callback ${name} needs the header X-Signature, as require.signed says`;
    assert.deepEqual(await signed(""), [says("paid")]);
    assert.deepEqual(await signed("only: { paths: [/refunded] }, "), [says("refunded")]);
    assert.deepEqual(await signed("except: { paths: [/paid] }, "), [says("refunded")]);
    const entry = "  signed: { in: [callbacks], header: [X-Signature] }\n";
    assert.deepEqual(await found(entry, api({ "/orders": { $ref: "https://other.example/p.json" } })), ["error require can't be checked everywhere: the $ref of some paths can't be read"]);
    assert.deepEqual(await found("  n: { header: [X-Signature] }\n  w: { in: [webhooks], severity: warn, header: [X-Signature] }\n", { ...api({}), webhooks: { a: { $ref: "https://other.example/p.json" } } }), ["warn require can't be checked everywhere: the $ref of some webhooks can't be read"]);
    const many = Object.fromEntries(Array.from({ length: 50_001 }, (_, i) => [`https://x.example/${i}`, { post: { responses } }]));
    assert.ok((await found("  s: { in: [callbacks], field: [responses] }\n", api({ "/orders": { post: { callbacks: { many }, responses } } }))).includes("error require can't be checked everywhere: the API has too many callbacks, so some aren't looked at"));
  });

  it("knows which parameters of a whole query are required", async () => {
    const query = (schema: object, more: object = { required: true }) => ({ get: { parameters: [{ name: "q", in: "querystring", content: { "application/x-www-form-urlencoded": { schema } }, ...more }], responses } });
    const page = { properties: { page: text } };
    const shop = { ...api({
      "/yes": query({ ...page, required: ["page"] }), "/all": query({ allOf: [page, { required: ["page"] }] }), "/unread": query({ ...page, $ref: "https://other.example/s.json" }),
      "/no": query(page), "/some": query({ ...page, oneOf: [{ required: ["page"] }, {}] }), "/maybe": query({ ...page, required: ["page"] }, {}),
    }), openapi: "3.2.0" };
    assert.deepEqual(await found("  p: { required: true, query: [page] }\n", shop), ["/no", "/some", "/maybe"].map((p) => `error GET ${p} needs the query parameter page to be required, not optional, as require.p says`));
  });

  it("is for GraphQL operations if the entry says so", async () => {
    const a = `directive @auth(role: String) on FIELD_DEFINITION | OBJECT
type Query { "All of them" orders(first: Int!, after: String): [Order] order(id: ID!, first: Int! = 5): Order }
type Mutation { login(name: String!): Order addOrder(key: ID!): Order @auth }
type Order { id: ID! }
`;
    const files = { "mem:///a.graphql": a, "mem:///b.graphql": 'extend type Mutation { removeOrder(id: ID!): Order }\ntype Subscription @auth { added: Order }\n' };
    const asks = async (entries: string) => {
      const { config, errors: wrong } = loadConfig(`extends: []\napis: { g: { format: graphql, files: ["*.graphql"] } }\nrequire:\n${entries}`, "mem:///.apiward.yaml");
      assert.deepEqual(wrong, []);
      const result = await check([{ id: "g", format: "graphql", files: Object.keys(files) }], { packs: [openapiPack, graphqlPack], host: new MemoryHost(files), rules: [requireRule(config!.require!, [openapiPack, graphqlPack])] });
      return result.issues.filter((i) => i.ruleId === "apiward/required").map((i) => `${i.location.uri.slice(-9, -8)}${i.location.range.start.line} ${i.message}`);
    };
    const auth = (name: string) => `mutation ${name} needs the directive @auth, as require.x says`;
    assert.deepEqual(await asks("  x: { in: [mutation], directive: [auth] }\n"), [`a3 ${auth("login")}`, `b1 ${auth("removeOrder")}`]);
    assert.deepEqual(await asks('  x: { in: [mutation, subscription], except: { paths: [/login] }, directive: ["@auth"] }\n'), [`b1 ${auth("removeOrder")}`]);
    assert.deepEqual(await asks("  x: { in: [query], argument: [first] }\n"), []);
    assert.deepEqual(await asks("  x: { in: [query], argument: [first], required: true }\n"), ["a2 query order needs the argument first to be required, not optional, as require.x says"]);
    assert.deepEqual(await asks("  x: { in: [query], only: { paths: ['/orders'] }, argument: [last] }\n"), ["a2 query orders needs the argument last, as require.x says"]);
    assert.deepEqual(await asks("  x: { in: [query], field: [description] }\n"), ["a2 query order needs the field description, as require.x says"]);
  });

  it("keeps entries for OpenAPI and GraphQL apart", () => {
    const wrong = (entry: string) => errors(`require: { a: ${entry} }\n`);
    assert.deepEqual(wrong("{ in: [paths, query], argument: [x] }"), ["require.a.in: query, mutation and subscription are GraphQL, and the others are OpenAPI: make an entry for each"]);
    assert.deepEqual(wrong("{ in: [query], argument: [x], header: [X] }"), ["require.a.header: GraphQL operations don't have this"]);
    assert.deepEqual(wrong("{ in: [query], only: { methods: [GET] }, argument: [x] }"), ["require.a.only.methods: GraphQL operations don't have this: say their names in paths, such as /login"]);
    assert.deepEqual(wrong("{ in: [query], field: [x-owner] }"), ["require.a.field: of GraphQL operations, this can only be description"]);
    assert.deepEqual(wrong("{ directive: [auth] }"), ["require.a.directive: this is for GraphQL: say in: [query, mutation], or one of them"]);
    assert.deepEqual(wrong("{ in: [query], field: [description], required: true }"), ["require.a.required: this is about argument, which isn't there"]);
    assert.deepEqual(wrong("{ in: [query] }"), ["require.a: it has to name something that operations need: directive, argument or field"]);
  });

  it("says what is wrong with an entry", () => {
    assert.match(errors("require: { a: { only: { paths: [/a] } } }\n")[0] ?? "", /^require\.a: it has to name something that operations need/);
    assert.match(errors("require: { a: { field: [x], responses: [404] } }\n")[0] ?? "", /^require\.a\.responses: this needs property or responseHeader/);
    for (const wrong of ["{ a: { field: [] } }", "{ a: { field: [x], only: {} } }", "{ a: { property: [x], responses: ['40X'] } }", "{ a: { property: [x], responses: [99] } }", "{ a: { feild: [x] } }"]) assert.ok(errors(`require: ${wrong}\n`).length > 0, wrong);
    const { config } = loadConfig("apis: { g: { files: [g.graphql] } }\nrequire: { a: { field: [x], except: { apis: [shpo] } } }\n", "mem:///.apiward.yaml");
    assert.deepEqual(config?.unmatched, ["require.a: all APIs are GraphQL, and this entry is for OpenAPI: say in: [query, mutation], or one of them", 'require.a: no API is called "shpo"']);
  });

  it("keeps an error that another entry warns of, and a baseline when the message changes", async () => {
    const shop = api({ "/a": { get: { tags: ["pay"], responses } } });
    const both = (text: string) => `  all: { field: [x-owner], severity: warn, message: ${text} }\n  pay: { only: { tags: [pay] }, field: [x-owner], message: ${text} }\n`;
    const [one, two] = [await issues(both("Who answers"), shop), await issues(both("Who helps"), shop)];
    assert.deepEqual(one.map((i) => i.severity).sort(), ["error", "warn"]);
    assert.deepEqual(one.map((i) => i.fingerprint), two.map((i) => i.fingerprint));
  });

  it("is reported at the operation in another file, unless several paths share it", async () => {
    const { config } = loadConfig("require: { e: { field: [x-owner] } }", "mem:///.apiward.yaml");
    const at = async (paths: object) => {
      const host = new MemoryHost({ "mem:///a.json": JSON.stringify(api(paths)), "mem:///orders.json": JSON.stringify({ get: { responses }, delete: { responses } }) });
      const result = await check([{ id: "a", entry: "mem:///a.json" }], { packs: [openapiPack], host, rules: [requireRule(config!.require!, [openapiPack])] });
      return result.issues.filter((i) => i.ruleId === "apiward/required").map((i) => `${i.location.uri.slice(7)}${i.location.pointer}`).sort();
    };
    assert.deepEqual(await at({ "/a": { $ref: "orders.json" } }), ["orders.json/delete", "orders.json/get"]);
    assert.deepEqual(await at({ "/a": { $ref: "orders.json" }, "/b": { $ref: "orders.json" } }), ["a.json/paths/~1a", "a.json/paths/~1a", "a.json/paths/~1b", "a.json/paths/~1b"]);
  });

  it("only remembers the APIs of the project", async () => {
    const rule = requireRule([{ name: "e", field: ["x-owner"] }], [openapiPack], ["shop"]);
    const host = new MemoryHost({ "mem:///a.json": JSON.stringify(api({})) });
    for (const id of ["shop", "other"]) await check([{ id, entry: "mem:///a.json" }], { packs: [openapiPack], host, rules: [rule] });
    assert.deepEqual([...rule.used.apis], ["shop"]);
  });

  it("is a rule like any other for check and the gate", () => {
    const { write, run: cli } = folder();
    const run = (...args: string[]) => {
      const { status, all } = cli("check", ...args);
      return { status, out: all };
    };
    write("a.json", JSON.stringify(api({ "/a": { get: { responses } } })));
    const config = (more: string) => write(".apiward.yaml", `extends: []\napis: { a: { entry: a.json } }\n${more}`);
    config("require: { o: { field: [x-owner], message: Who answers questions } }\n");
    assert.match(run().out, /error {2}GET \/a needs the field x-owner, as require\.o says: Who answers questions {2}apiward\/required/);
    assert.equal(run().status, 1);
    config("require: { o: { field: [x-owner] } }\nrules: { apiward/required: off }\n");
    assert.equal(run().status, 0);
    config("require: { o: { field: [x-owner], severity: off } }\ngate: { mandatory: [apiward/required] }\n");
    assert.match(run().out, /"apiward\/required" is turned off, so it can't be mandatory/);
    config("require: { o: { only: { apis: [a] }, field: [x-owner] } }\n");
    write("other.json", JSON.stringify(api({})));
    assert.match(run("other.json", "--config", ".apiward.yaml").out, /other\.json: not an API of the config, so require there can miss what depends on apis \(o\)/);
    // An entry that fits nothing is a mistake, but only a check of all APIs can tell
    config("require: { typo: { only: { paths: [/ordrs] }, field: [x-owner] }, ok: { only: { methods: [GET, POST] }, field: [responses] } }\n");
    assert.match(run().out, /require\.typo in \.apiward\.yaml checks nothing: no operation fits it/);
    assert.doesNotMatch(run().out, /require\.ok/);
    write(".apiward.yaml", "extends: []\napis: { a: { entry: a.json }, b: { entry: other.json } }\nrequire: { typo: { only: { paths: [/ordrs] }, field: [x-owner] } }\n");
    for (const args of [["--api", "a"], ["a.json", "--config", ".apiward.yaml"]]) {
      const one = run(...args, "--strict-config");
      assert.deepEqual([one.status, /checks nothing/.test(one.out)], [0, false]);
    }
    assert.match(run().out, /checks nothing/);
    // An entry for GraphQL, without and with a schema that it fits
    for (const [apis, sdl, idle] of [["", "", true], [", g: { files: [s.graphql] }", "type Query { a: Int }", true], [", g: { files: [s.graphql] }", "type Mutation { a: Int }\ntype Query { a: Int }", false]] as const) {
      write("s.graphql", sdl);
      write(".apiward.yaml", `extends: []\napis: { a: { entry: a.json }${apis} }\nrequire: { gql: { in: [mutation], argument: [a] }, rest: { severity: info, field: [x-owner] } }\n`);
      const { out } = run();
      assert.equal(/require\.gql in \.apiward\.yaml checks nothing/.test(out), idle, out);
      assert.equal(/mutation a needs the argument a/.test(out), !idle, out);
      assert.doesNotMatch(out, /require\.rest in/);
    }
    // Nobody knows what wasn't read
    write("unread.json", "{");
    write(".apiward.yaml", "extends: []\napis: { a: { entry: a.json }, u: { entry: unread.json } }\nrequire: { gql: { in: [mutation], argument: [a] } }\n");
    for (const args of [[], ["--api", "a"]]) assert.doesNotMatch(run(...args).out, /require\.gql in/);
    // A mandatory rule that has nothing for this kind of API
    for (const [entry, other, name] of [["in: [mutation], argument: [a]", "a: { entry: a.json", "OpenAPI"], ["field: [x-owner]", "a: { files: [s.graphql]", "GraphQL"]] as const) {
      write(".apiward.yaml", `extends: []\napis: { ${other}, gate: { mandatory: [apiward/required] } } }\nrequire: { e: { ${entry} } }\n`);
      assert.match(run().out, new RegExp(`"apiward/required" checks nothing for ${name}`));
    }
    config("gate: { mandatory: [apiward/required] }\n");
    assert.match(run().out, /checks nothing without require in the config/);
  });
});
