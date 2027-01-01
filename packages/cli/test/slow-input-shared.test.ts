import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { check, diffApis, MemoryHost, requireRule } from "@apiward/engine";
import { openapiPack, upgradeOpenApi } from "@apiward/format-openapi";
import { cpuTime, quick, within } from "./slow-input.ts";

describe("text made to be slow: what thousands of operations share", () => {
  it("what a project requires of operations that share all they have", async () => {
    const count = 5000;
    const name = (i: number) => `n${i}`;
    const map = <T>(make: (i: number) => T) => Object.fromEntries(Array.from({ length: count }, (_, i) => [name(i), make(i)]));
    const ref = (i: number) => ({ $ref: `#/components/schemas/${name(i % count)}` });
    const schemas = map((i) => ({ allOf: [ref(i + 1), ref(i * 7), ref(i * 13)], oneOf: [ref(i + 2), ref(i + 3)] }));
    const content = { "application/json": { schema: ref(0) } };
    const answer = { description: "", headers: map(() => ({})), content };
    const item = { parameters: Array.from({ length: count }, (_, i) => ({ name: name(i), in: "query" })), get: { tags: Array.from({ length: count }, (_, i) => name(i)), requestBody: { content }, responses: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [String(200 + i), { $ref: "#/components/responses/A" }])) } };
    const doc = { openapi: "3.1.0", info: { title: "A", version: "1" }, paths: Object.fromEntries(Array.from({ length: count }, (_, i) => [`/p${i}`, { $ref: "#/components/pathItems/X" }])), components: { schemas, responses: { A: answer }, pathItems: { X: item } } };
    const rule = requireRule([{ name: "a", only: { tags: ["none", "n1"] }, query: ["x"], property: ["x"] }, { name: "b", responses: ["4XX"], property: ["x"], responseHeader: ["x"] }], openapiPack.attributes);
    const start = cpuTime();
    const { issues } = await check([{ id: "a", entry: "mem:///a.json" }], { host: new MemoryHost({ "mem:///a.json": JSON.stringify(doc) }), packs: [openapiPack], rules: [rule] });
    within(cpuTime() - start, 15_000);
    assert.ok(issues.filter((i) => i.ruleId === "apiward/required").length >= count);
  });

  it("operations and parameters that thousands of paths share, for what a project requires", async () => {
    const count = 8000;
    const each = <T>(make: (i: number) => [string, T]) => Object.fromEntries(Array.from({ length: count }, (_, i) => make(i)));
    const run = async (doc: object, requirement: object) => {
      const start = cpuTime();
      const { issues } = await check([{ id: "a", entry: "mem:///a.json" }], { host: new MemoryHost({ "mem:///a.json": JSON.stringify(doc) }), packs: [openapiPack], rules: [requireRule([{ name: "a", ...requirement }], openapiPack.attributes)] });
      within(cpuTime() - start, 15_000);
      return issues.filter((i) => i.ruleId === "apiward/required").map((i) => i.message);
    };
    const info = { title: "A", version: "1" };
    const many = { openapi: "3.2.0", info, paths: each((i) => [`/p${i}`, { $ref: "#/components/pathItems/X" }]), components: { pathItems: { X: { additionalOperations: each((i) => [`M${i}`, { responses: {} }]) } } } };
    assert.ok((await run(many, { field: ["x-owner"], header: ["a", "b", "c", "d"] })).some((m) => m.includes("63,950,000 of its operations aren't looked at")));
    const methods = Object.fromEntries(["get", "put", "post", "delete", "options", "head", "patch"].map((m) => [m, { responses: {} }]));
    const old = { swagger: "2.0", info, paths: each((i) => [`/p${i}`, { $ref: "#/x-items/X" }]), "x-items": { X: { ...methods, parameters: Array.from({ length: count }, (_, i) => ({ name: `q${i}`, in: "query", type: "string" })) } } };
    assert.deepEqual((await run(old, { property: ["code"] })).filter((m) => m.includes("everywhere")), ["require can't be checked everywhere: the API is too large, so 6,000 of its operations aren't looked at"]);
    const sharing = (operation: object, method = "post") => ({ openapi: "3.2.0", info, paths: Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`/p${i}`, { $ref: "#/components/pathItems/X" }])), components: { pathItems: { X: method === "post" ? { post: operation } : { additionalOperations: { [method]: operation } } } } });
    const code = { schema: { properties: { code: {} } } };
    const inputs: [object, object][] = [
      [sharing({ "x-owner": Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, 1])), responses: {} }), { field: ["x-owner"] }],
      [sharing({ "x-owner": `${" ".repeat(1_000_000)}a`, responses: {} }), { field: ["x-owner"] }],
      [sharing({ requestBody: { content: each((i) => [`application/v${i}+json`, code]) }, responses: {} }), { property: ["code"] }],
      [sharing({ "x-owner": "a", responses: {} }, "M".repeat(1_000_000)), { only: { methods: ["GET"] }, field: ["x-owner"] }],
    ];
    for (const [doc, requirement] of inputs) assert.deepEqual(await run(doc, requirement), []);
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const circle = { openapi: "3.1.0", info, paths: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`/p${i}`, { post: { requestBody: { content: { "application/json": { schema: ref("S") } } }, responses: {} } }])), components: { schemas: { S: { allOf: Array(1000).fill(ref("A")) }, A: { allOf: [ref("S")], oneOf: Array(50_000).fill(true) } } } };
    await run(circle, { property: ["code"] });
    const lists = { required: Array.from({ length: 50_000 }, (_, i) => `n${i}`), patternProperties: each((i) => [`^(a|b${i})+$`, {}]) };
    const patterns = { ...circle, components: { schemas: { S: { allOf: Array(1000).fill(ref("A")) }, A: { allOf: [ref("S")], ...lists } } } };
    assert.equal((await run(patterns, { property: ["code"] })).length, 300);
  });

  it("headers that thousands of answers share, behind long and many references", async () => {
    const count = 20_000;
    const inAnswer = (to: (i: number) => string) => ({ description: "OK", headers: Object.fromEntries(Array.from({ length: count }, (_, i) => [`X-${i}`, { $ref: to(i) }])) });
    const long = { B: { $ref: `#${"/x".repeat(count * 20)}` } };
    const chain = Object.fromEntries(Array.from({ length: count }, (_, i) => [`c${i}`, { $ref: `#/components/headers/c${(i + 1) % count}` }]));
    for (const [what, headers, to] of [["long", long, () => "#/components/headers/B"], ["a circle", chain, (i: number) => `#/components/headers/c${i}`]] as const) {
      const text = JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { 200: inAnswer(to) } } } }, components: { headers } });
      const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": text }));
      assert.equal(quick(what, () => openapiPack.names!(graph, "3.1.0")).names.length, count);
    }
  });

  it("bodies of paths that thousands of operations get", async () => {
    const each = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
    const responses = { 200: { description: "" } };
    const fields = { x: { parameters: each(5000, (i) => ({ name: `f${i}`, in: "formData", type: "string" })) } };
    const chain = Object.fromEntries(each(5000, (i) => [`c${i}`, { $ref: `#/x-items/c${i + 1}`, parameters: [{ name: `b${i}`, in: "body", schema: {} }] }]));
    const wide = { x: { parameters: [...each(20_000, (i) => ({ name: `q${i}`, in: "query", type: "string" })), { name: "b", in: "body", schema: {} }] } };
    for (const [items, to] of [[fields, "x"], [chain, "c0"], [wide, "x"]] as const) {
      const paths = Object.fromEntries(each(5000, (i) => [`/p${i}`, { $ref: `#/x-items/${to}`, post: { responses } }]));
      const text = JSON.stringify({ swagger: "2.0", info: { title: "A", version: "1" }, paths, "x-items": items });
      const start = cpuTime();
      await upgradeOpenApi("mem:///a.json", new MemoryHost({ "mem:///a.json": text }), "3.0");
      within(cpuTime() - start, 8000);
    }
  });

  it("a path item with thousands of operations that thousands of paths share", async () => {
    const each = (make: (i: number) => [string, object]) => Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => make(i)));
    const time = async (paths: object, most: number) => {
      const api = { openapi: "3.2.0", info: { title: "A", version: "1" }, paths, components: { pathItems: { x: { additionalOperations: each((i) => [`M${i}`, { responses: { 200: { description: "" } } }]) } } } };
      const start = cpuTime();
      const { issues } = await check([{ id: "a", entry: "mem:///a.json" }], { host: new MemoryHost({ "mem:///a.json": JSON.stringify(api) }), packs: [openapiPack] });
      const ms = cpuTime() - start;
      within(ms, most);
      places = issues.map((i) => i.location.pointer);
      return issues.map((i) => i.message);
    };
    let places: string[] = [];
    const shared = { $ref: "#/components/pathItems/x" };
    const more = (messages: readonly string[]) => messages.flatMap((m) => /^([\d,]+) more path parameters/.exec(m)?.[1]?.replaceAll(",", "") ?? []).map(Number);
    assert.deepEqual(await time(each((i) => [`/p${i}`, shared]), 2000), []);
    const twice = { parameters: [{ name: "id", in: "path", schema: {} }], get: { responses: { 200: { description: "" } } } };
    const lacking = await time({ ...each((i) => [`/p${i}/{a}`, shared]), "/z/{id}/{id}": twice }, 5000);
    const [n = 0] = more(lacking);
    assert.equal(n + lacking.filter((m) => m.includes("uses {a} but declares no")).length, 100_000_000);
    assert.ok(places.includes("/components/pathItems/x"));
    // Everything else is still checked, and a new problem is reported at its own path
    assert.ok(lacking.some((m) => m.includes("uses {id} more than once")) && lacking.some((m) => m.includes('"id" must be marked')));
    assert.deepEqual(more(await time({ ...each((i) => [`/p${i}/{a}`, shared]), "/new/{id}": { get: twice.get } }, 5000)).sort((a, b) => a - b), [1, n]);
    assert.equal(more(await time({ [`/${Array.from({ length: 10_000 }, (_, i) => `{a${i}}`).join("/")}`]: shared }, 5000)).length, 1);
  });

  it("path parameters that are declared thousands of times, or have long names", async () => {
    const each = (n: number, make: (i: number) => [string, object]) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));
    const time = async (what: string, api: object, most: number) => {
      const start = cpuTime();
      const { issues } = await check([{ id: "a", entry: "mem:///a.json" }], { host: new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.2.0", info: { title: "A", version: "1" }, ...api }) }), packs: [openapiPack] });
      within(cpuTime() - start, most, what);
      return issues.length;
    };
    const responses = { 200: { description: "" } };
    const id = (name: string) => ({ name, in: "path", required: true, schema: {} });
    const uses = (n: number, path: (i: number) => string) => each(n, (i) => [path(i), { $ref: "#/components/pathItems/x" }]);
    const x = { additionalOperations: each(10_000, (i) => [`M${i}`, { parameters: [{ $ref: "#/components/parameters/id" }], responses }]) };
    assert.equal(await time("declared", { paths: uses(10_000, (i) => `/p${i}/{id}`), components: { parameters: { id: id("id") }, pathItems: { x } } }, 4000), 0);
    assert.ok((await time("long name", { paths: uses(10_000, (i) => `/p${i}`), components: { pathItems: { x: { parameters: [id("n".repeat(1_000_000))], get: { responses } } } } }, 3000)) < 20);
    // What doesn't fit has the place of the parameter, as what is listed has
    const unused = await check([{ id: "a", entry: "mem:///a.json" }], { host: new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.2.0", info: { title: "A", version: "1" }, paths: each(60_000, (i) => [`/p${i}`, { parameters: [{ $ref: "#/components/parameters/id" }], get: { responses } }]), components: { parameters: { id: id("id") } } }) }), packs: [openapiPack] });
    const messages = unused.issues.map((i) => i.message);
    assert.deepEqual([...new Set(unused.issues.map((i) => i.location.pointer))], ["/components/parameters/id"]);
    assert.equal(messages.filter((m) => m.includes("does not appear")).length + Number(/^([\d,]+) more path/.exec(messages.find((m) => m.includes(" more path ")) ?? "")?.[1]?.replaceAll(",", "")), 60_000);
    await time("many of both", { paths: uses(10_000, (i) => `/p${i}`), components: { pathItems: { x: { parameters: Array.from({ length: 10_000 }, (_, i) => id(`n${i}`)), get: { responses } } } } }, 5000);
    await time("twice", { paths: { [`/${Array.from({ length: 50_000 }, (_, i) => `{a${i}}`).join("/")}/{a49999}`]: {} } }, 3000);
  });

  it("a list of parameters that operations share as a YAML alias", async () => {
    const yaml = `openapi: 3.1.0
info: { title: A, version: "1" }
paths:
  /a/{id}/{b}:
    get: { parameters: &shared [{ name: id, in: path, required: true, schema: {} }], responses: { "200": { description: "" } } }
    put: { parameters: *shared, responses: { "200": { description: "" } } }
    post: { responses: { "200": { description: "" } } }
`;
    const { issues } = await check([{ id: "a", entry: "mem:///a.yaml" }], { host: new MemoryHost({ "mem:///a.yaml": yaml }), packs: [openapiPack] });
    assert.deepEqual(issues.map((i) => i.message.split(" but ")[0]).sort(), ["GET /a/{id}/{b} uses {b}", "POST /a/{id}/{b} uses {b}", "POST /a/{id}/{b} uses {id}", "PUT /a/{id}/{b} uses {b}"]);
  });

  it("security, servers, callbacks and anchors that thousands of operations share", async () => {
    const each = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
    const api = (n: number, operation: (i: number) => object, rest: object = {}) =>
      JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, ...rest, paths: Object.fromEntries(each(n, (i) => [`/p${i}`, { post: { responses: { 200: { description: "OK" } }, ...operation(i) } }])) });
    const scopes = (prefix: string) => ({ security: each(20_000, (i) => ({ o: [`${prefix}${i}`] })) });
    const servers = (n: number, prefix: string) => ({ servers: each(n, (i) => ({ url: `https://${prefix}${i}.example` })) });
    const callback = (n: number, type: string) => ({ components: { callbacks: { c: Object.fromEntries(each(n, (i) => [`{$request.query.u${i}}`, { post: { requestBody: { content: { "application/json": { schema: { type } } } } } }])) } } });
    const answers = (n: number, type: string) => ({ components: { callbacks: { c: { "{$request.query.u}": { post: { responses: Object.fromEntries(each(n, (i) => [`x${i}`, { description: "", content: { a: { schema: { type } } } }])) } } } } } });
    const leadsTo = (schema: object) => ({ requestBody: { content: { "application/json": { schema } } } });
    const shares = (i: number, more: object) => leadsTo({ type: "object", title: String(i), ...more, allOf: [{ $ref: "#/components/schemas/U" }] });
    const union = (key: string, variant: object) => ({ components: { schemas: { U: { [key]: each(20_000, () => variant) } } } });
    const titled = (type: string) => ({ components: { schemas: { U: { oneOf: each(3000, (i) => ({ title: "T", type, maxLength: i })) } } } });
    const statuses = (prefix: string) => JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, webhooks: { w: { post: { responses: Object.fromEntries(each(40_000, (i) => [`${prefix}${i}XX`, { description: "" }])) } } } });
    const madeUp = { type: each(20_000, (i) => `t${i}`) };
    const deep = (type: string) => api(1, () => leadsTo(each(200, () => 0).reduce<object>((variant) => ({ oneOf: [variant, { type: "boolean" }] }), { type, description: "x".repeat(2_000_000) })));
    const twoUnions = (title: string) => api(400, (i) => leadsTo({ title: title + String(i), allOf: [{ $ref: "#/components/schemas/U" }] }), { components: { schemas: { U: { allOf: [{ oneOf: [{ properties: Object.fromEntries(each(30_000, (i) => [`p${i}`, { type: "string" }])) }, { type: "string" }] }, { anyOf: [{ type: "object" }, { type: "string" }] }] } } } });
    const equal = (type: string) => api(1, () => leadsTo({ type: ["string", "integer"], oneOf: each(2000, () => ({ title: "T", type, description: "x".repeat(5000) })) }));
    const called = () => ({ callbacks: { c: { $ref: "#/components/callbacks/c" } } });
    const dynamic = (type: string) => ({ components: { schemas: Object.fromEntries(each(5000, (i) => [`S${i}`, { $dynamicAnchor: "n", type, title: String(i) }])) } });
    const leads = (i: number) => ({ requestBody: { content: { "application/json": { schema: { $dynamicRef: "#n", title: String(i) } } } } });
    const variables = (n: number) => ({ servers: [{ url: "https://{v}.example", variables: { v: { default: "a", enum: each(n, (i) => `e${i}`) } } }] });
    const many = (type: string) => api(1, () => ({ requestBody: { content: { "application/json": { schema: { $ref: "#b1" } } } } }), { components: { schemas: { S: each(900, () => 0).reduce<object>((not) => ({ not }), { $defs: Object.fromEntries(each(30_000, (i) => [`d${i}`, { $anchor: `b${i}`, type }])) }) } } });
    const long = { servers: [{ url: `https://a.example/${"a".repeat(9900)}{v}`, variables: { v: { default: "a", enum: each(300_000, String) } } }] };
    const manyPlaces = (type: string) => api(1, () => ({ requestBody: { content: { "application/json": { schema: { $dynamicRef: "#n" } } } } }), { components: { schemas: { ...Object.fromEntries(each(150_000, (i) => [`S${i}`, { $dynamicAnchor: "n" }])), S0: { $dynamicAnchor: "n", type } } } });
    const chained = (type: string) => api(1, () => ({ requestBody: { content: { "application/json": { schema: type === "string" ? { $dynamicRef: "#n0", minProperties: 1 } : { type } } } } }), { components: { schemas: Object.fromEntries(each(40, (i) => each(8, (j) => [`S${i}x${j}`, { $dynamicAnchor: `n${i}`, ...(i < 39 ? { $dynamicRef: `#n${i + 1}` } : { type: "string" }) }])).flat()) } });
    const besides = (ref: string, places: number) => api(3000, (i) => ({ requestBody: { content: { "application/json": { schema: { $dynamicRef: ref, minProperties: 1, title: String(i) } } } } }), { components: { schemas: { ...Object.fromEntries(each(places, (i) => [`S${i}`, { $dynamicAnchor: "n", type: "object" }])), One: { $dynamicAnchor: "one", type: "object" } } } });
    const cases: Record<string, [before: string, after: string, error?: RegExp]> = {
      "thousands of references that can mean thousands of schemas, and then one": [besides("#n", 3000), besides("#one", 3000), /too many different variants/],
      "the same with fewer schemas": [besides("#n", 50), besides("#one", 50)],
      "references that lead to several others, again and again": [chained("string"), chained("integer"), /too many different variants/],
      "alternatives under security": [api(1, () => ({}), scopes("a")), api(1, () => ({}), scopes("b")), /too many alternatives under security/],
      "the same alternatives": [api(5000, () => ({}), scopes("a")), api(5000, () => ({}), scopes("a"))],
      "other alternatives for thousands": [api(5000, () => ({}), scopes("a")), api(5000, () => ({}), { security: [{ o: [] }] }), /too many alternatives under security/],
      servers: [api(5000, () => ({}), servers(5000, "a")), api(5000, () => servers(1, "b"), servers(5000, "a")), /too many servers/],
      "a callback without changes": [api(5000, called, callback(5000, "string")), api(5000, called, callback(5000, "string"))],
      "a callback with changes": [api(5000, called, callback(5000, "string")), api(5000, called, callback(5000, "integer")), /too many callbacks/],
      "answers to a callback with changes": [api(5000, called, answers(5000, "string")), api(5000, called, answers(5000, "integer")), /too many callbacks/],
      "statuses of receivers that all look like a range": [statuses("a"), statuses("b")],
      "a oneOf of very many types": [api(1, () => leadsTo({ type: "object" })), api(1, () => leadsTo({ type: "object", allOf: [{ oneOf: each(40_000, (i) => ({ type: `t${i}` })) }] }))],
      "one variant with very many types, again and again": [api(1, () => leadsTo({ type: "string" })), api(1, () => leadsTo({ oneOf: [{ type: "string" }, ...each(20_000, () => ({ $ref: "#/components/schemas/M" }))] }), { components: { schemas: { M: { type: ["string", ...each(20_000, (i) => `t${i}`)] } } } })],
      "made-up types that thousands of operations share": [api(5000, (i) => shares(i, {}), { components: { schemas: { U: madeUp } } }), api(5000, (i) => shares(i, { minProperties: 1 }), { components: { schemas: { U: madeUp } } })],
      "values that thousands of operations share": [api(5000, (i) => shares(i, {}), { components: { schemas: { U: { enum: madeUp.type } } } }), api(5000, (i) => shares(i, { minProperties: 1 }), { components: { schemas: { U: { enum: madeUp.type } } } }), /too many different variants/],
      "a oneOf in a oneOf in a oneOf, around a long text": [deep("string"), deep("integer")],
      "two unions that hundreds of operations share, with a long variant": [twoUnions("A"), twoUnions("B")],
      "the same, and one property of it changes": [twoUnions("A"), twoUnions("B").replace('"p7":{"type":"string"}', '"p7":{"type":"integer"}')],
      "thousands of equal long variants": [equal("string"), equal("integer")],
      "a oneOf that thousands of operations share": [api(2000, (i) => shares(i, {}), union("oneOf", { type: "string" })), api(2000, (i) => shares(i, { minProperties: 1 }), union("oneOf", { type: "integer" })), /too many different variants/],
      "a oneOf with very many other variants": [api(1, (i) => shares(i, {}), titled("string")), api(1, (i) => shares(i, {}), titled("integer")), /too many different variants/],
      "a new anyOf that thousands of operations share": [api(2000, (i) => leadsTo({ type: "object", title: String(i) })), api(2000, (i) => shares(i, {}), union("anyOf", { required: ["a"] })), /too many different variants/],
      "dynamic anchors": [api(5000, leads, dynamic("string")), api(5000, leads, dynamic("integer")), /too many/],
      "server variables": [api(1, () => ({}), variables(100_000)), api(1, () => ({}), variables(100_000))],
      "server variables that repeat a long text": [api(1, () => ({}), { servers: [{ url: "{v}".repeat(20_000), variables: { v: { default: "x".repeat(100_000) } } }] }), api(1, () => ({}))],
      "server variables with too many values": [api(1, () => ({}), { servers: [{ url: `https://{v}.example/${"{w}".repeat(5000)}`, variables: { v: { default: "a", enum: each(5000, String) } } }] }), api(1, () => ({})), /too many servers/],
      "server variables in a long address": [api(1, () => ({}), long), api(1, () => ({})), /too many servers/],
      "a server with very many variables": [api(1, () => ({}), { servers: [{ url: each(100_000, (i) => `{a${i}}`).join("") }] }), api(1, () => ({}), servers(1, "b"))],
      "a server with very many variables to fit in": [api(1, () => ({}), { servers: [{ url: `https://${"a".repeat(9000)}` }] }), api(1, () => ({}), { servers: [{ url: each(5000, (i) => `{a${i}}`).join("a") }] }), /too many servers/],
      "many values that thousands of operations share": [api(5000, () => ({}), variables(100_000)), api(5000, () => servers(1, "b"), variables(100_000)), /too many servers/],
      "one dynamic anchor for very many": [manyPlaces("string"), manyPlaces("integer")],
      "many anchors deep inside": [many("string"), many("integer")],
      "an anchor deep inside": [api(1, () => ({ requestBody: { content: { "application/json": { schema: { $ref: "#n" } } } } }), { components: { schemas: { S: each(900, () => 0).reduce<object>((not) => ({ not }), { $anchor: "n" }) } } }), api(1, () => ({}))],
    };
    for (const [what, [before, after, error]] of Object.entries(cases)) {
      const host = new MemoryHost({ "mem:///a.json": before, "mem:///b.json": after });
      const start = cpuTime();
      const { toolErrors } = diffApis(await openapiPack.assemble("mem:///a.json", host), await openapiPack.assemble("mem:///b.json", host), openapiPack);
      const ms = cpuTime() - start;
      if (process.env["SHOW"]) console.log(what, Math.round(ms), toolErrors.join());
      if (error === undefined) assert.deepEqual(toolErrors, [], what);
      else assert.match(toolErrors.join(), error, what);
      // The slowest ones compare 400,000 pairs before they give up: 2 seconds, and up to 11 on GitHub, where other tests run at the same time
      within(ms, 30_000, what);
    }
  });

  it("path items with a $ref to each other and more next to it", async () => {
    const n = 5000;
    const each = (make: (i: number) => object) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/p${i}/{id}`, make(i)]));
    const responses = { 200: { description: "OK" } };
    const query = (i: number) => ({ name: `q${i}`, in: "query", schema: { type: "string" } });
    const shapes: Record<string, object> = {
      "a chain": { paths: each((i) => (i === 0 ? { get: { responses } } : { $ref: `#/paths/~1p${i - 1}~1{id}`, parameters: [query(i)] })) },
      "many operations behind them": { paths: each((i) => ({ $ref: "#/components/pathItems/x", parameters: [query(i)] })), components: { pathItems: { x: { additionalOperations: Object.fromEntries(Array.from({ length: n }, (_, i) => [`M${i}`, { responses }])) } } } },
    };
    const more = (make: (i: number) => object = () => ({ responses })) => ({ additionalOperations: Object.fromEntries(Array.from({ length: n }, (_, i) => [`M${i}`, make(i)])) });
    const pathItems = (near: object, far: object) => ({ components: { pathItems: { near: { $ref: "#/components/pathItems/far", ...near }, far } } });
    const parameters = Array.from({ length: n }, (_, i) => query(i));
    // These take linear time, so all of it is checked
    const whole: Record<string, object> = {
      "operations that others override": { paths: each(() => ({ $ref: "#/components/pathItems/near", "x-a": 1 })), ...pathItems(more(), more()) },
      "an extension next to each reference": { paths: each(() => ({ $ref: "#/components/pathItems/far", "x-a": 1 })), ...pathItems({}, more()) },
    };
    const start = { "/a/{id}": { $ref: "#/components/pathItems/near" } };
    shapes["parameters that others override"] = { paths: { ...start, "/b/{id}": { $ref: "#/components/pathItems/near", get: { responses } } }, ...pathItems({ parameters }, { parameters, ...more() }) };
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`M${i}`, { responses }]));
    const link = (i: number) => ({ $ref: `#/components/pathItems/i${i + 1}`, additionalOperations: many });
    shapes["a chain in which all have the same operations"] = { paths: each((i) => ({ $ref: "#/components/pathItems/i0", parameters: [query(i)] })), components: { pathItems: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`i${i}`, i === 299 ? { get: { responses } } : link(i)])) } };
    // An ordinary path is checked in any case
    Object.assign((shapes["a chain"] as { paths: object }).paths, { "/users/{user}": { get: { responses } } });
    for (const [what, api] of Object.entries({ ...shapes, ...whole })) {
      const host = new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.2.0", info: { title: "A", version: "1" }, ...api }) });
      const start = cpuTime();
      const { issues } = await check([{ id: "a", entry: "mem:///a.json" }], { host, packs: [openapiPack], optional: ["agents", "recommended"] });
      const ms = cpuTime() - start;
      if (process.env["SHOW"]) console.log(what, Math.round(ms));
      within(ms, 10_000, what);
      assert.equal(issues.some((i) => / paths weren't checked/.test(i.message)), !(what in whole), what);
      if (what === "a chain") assert.ok(issues.some((i) => i.message.startsWith("GET /users/{user} uses {user}")), what);
      const graph = await openapiPack.assemble("mem:///a.json", host);
      quick(`tools: ${what}`, () => openapiPack.tools?.(graph, "3.2.0"), 5000);
    }
  });
});
