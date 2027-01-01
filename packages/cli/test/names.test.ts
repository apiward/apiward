import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryHost } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { readNames } from "../src/names.ts";
import { quick } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-names-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [MAIN, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const run = (...args: string[]) => cli("dictionary", ...args);

/** An API with these properties, and more parts if needed. */
const api = (properties: object, more: object = {}) => ({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: {}, components: { schemas: { T: { type: "object", properties }, ...((more as any).schemas ?? {}) } }, ...((more as any).paths ? { paths: (more as any).paths } : {}) });
const compare = async (docs: Record<string, unknown>, mayDiffer?: Record<string, string>) => {
  const files = Object.fromEntries(Object.entries(docs).map(([id, doc]) => [`mem:///${id}.json`, JSON.stringify(doc)]));
  return readNames(Object.keys(docs).map((id) => ({ id, entry: `mem:///${id}.json` })), [openapiPack], new MemoryHost(files), mayDiffer === undefined ? {} : { mayDiffer });
};
const found = async (...docs: unknown[]) => (await compare(Object.fromEntries(docs.map((d, i) => [`api${i}`, d])))).differences.map((d) => `${d.kind} ${d.variants.map((v) => v.is).join(" | ")}`);
const x = (...schemas: unknown[]) => found(...schemas.map((s) => api({ x: s })));

describe("names of several APIs", () => {
  it("differ by types that no value has together", async () => {
    assert.deepEqual(await x({ type: "string" }, { type: "integer" }), ["type integer | string"]);
    assert.deepEqual(await x({ type: "string", format: "uuid" }, { type: "string", format: "date" }), ["type string (date) | string (uuid)"]);
    assert.deepEqual(await x({ const: "ok" }, { enum: [1, 2] }, { type: "string" }), ["type string | integer"]);
    assert.deepEqual(await x({ type: "array", items: {} }, { type: "object" }), ["type array | object"]);
  });

  it("don't differ by what a client doesn't notice, or what isn't said", async () => {
    for (const pair of [
      [{ type: "string" }, { type: ["string", "null"] }], [{ type: "string" }, { anyOf: [{ type: "string" }, { type: "null" }] }], [{ type: "integer", format: "int32" }, { type: "integer", format: "int64" }],
      [{ type: "integer" }, { type: "number" }], [{ type: "string" }, { type: "string", format: "uuid" }], [{ type: "string", maxLength: 5 }, { type: "string", enum: ["a"] }],
      [{ type: ["string", "object"] }, { type: "object" }], [{ type: "string" }, {}], [{ type: "string" }, true], [{ type: "string" }, { type: "null" }],
      [{ oneOf: [{ type: "string" }, {}] }, { type: "integer" }], [{ properties: {} }, { type: "object" }], [{ allOf: [{}, { type: "string" }] }, { type: "string" }],
      [{ type: "string", format: "uri" }, { type: "string", format: "uri-reference" }], [{ type: "string", format: "uuid" }, { type: "string", format: "customer-id" }],
    ]) assert.deepEqual(await x(...pair), [], JSON.stringify(pair));
  });

  it("have what all parts of a schema say together", async () => {
    assert.deepEqual(await x({ allOf: [{ type: "string" }, { format: "uuid", type: "string" }] }, { type: "string", format: "date" }), ["type string (date) | string (uuid)"]);
    assert.deepEqual(await x({ properties: {}, anyOf: [{ required: ["a"] }, { required: ["b"] }] }, { type: "integer" }), ["type integer | object"]);
    assert.deepEqual(await x({ type: ["string", "integer"], enum: [1, 2] }, { type: "string" }), ["type integer | string"]);
  });

  it("have the same types in any order, also in a cycle", async () => {
    const schemas = { Cat: { allOf: [{ $ref: "#/components/schemas/Pet" }, { type: "object" }] }, Pet: { oneOf: [{ $ref: "#/components/schemas/Cat" }] } };
    const [cat, pet] = [{ cat: { $ref: "#/components/schemas/Cat" } }, { pet: { $ref: "#/components/schemas/Pet" } }];
    for (const properties of [{ ...cat, ...pet }, { ...pet, ...cat }]) assert.deepEqual(await found(api(properties, { schemas }), api({ pet: { type: "string" }, cat: { type: "string" } })), ["type object | string", "type object | string"]);
  });

  it("are no patterns, and numbers in them count", async () => {
    const pattern = (type: string) => api({}, { schemas: { P: { patternProperties: { "^x-": { type, properties: { inner: { type } } } } } } });
    assert.deepEqual((await compare({ a: pattern("string"), b: pattern("integer") })).differences.map((d) => d.name), ["inner"]);
    assert.deepEqual(await found(api({ p99_9: {}, v1_10: {} }), api({ p999: {}, v11_0: {} })), []);
    assert.deepEqual(await found(api({ line_1: {} }), api({ line1: {} })), ["spelling line1 | line_1"]);
  });

  it("are in the content of a text, too", async () => {
    const inside = api({ data: { type: "string", contentMediaType: "application/json", contentSchema: { properties: { x: { type: "integer" } } } } });
    assert.deepEqual(await found(inside, api({ x: { type: "string" } })), ["type integer | string"]);
  });

  it("aren't compared inside one API", async () => {
    const both = api({ x: { type: "string" } }, { schemas: { U: { type: "object", properties: { x: { type: "integer" }, y_z: {}, yZ: {} } } } });
    assert.deepEqual(await found(both, api({ other: {} })), []);
    // But with another API, each of its own uses counts
    assert.deepEqual(await found(both, api({ x: { type: "string" } })), ["type string | integer"]);
  });

  it("follow references, and have the place of each", async () => {
    const report = await compare({ a: api({ x: { $ref: "#/components/schemas/Id" } }, { schemas: { Id: { type: "string", format: "uuid" } } }), b: api({ x: { type: "integer" } }) });
    assert.deepEqual(report.differences[0]?.variants.map((v) => v.apis), [
      [{ api: "b", count: 1, uri: "mem:///b.json", pointer: "/components/schemas/T/properties/x" }],
      [{ api: "a", count: 1, uri: "mem:///a.json", pointer: "/components/schemas/T/properties/x" }],
    ]);
  });

  it("can be written in different ways, but parameters in another one than properties", async () => {
    assert.deepEqual(await found(api({ customerId: {} }), api({ customer_id: {} }), api({ customerId: {} })), ["spelling customerId | customer_id"]);
    const query = (name: string, schema: object = {}) => ({ paths: { "/t": { get: { parameters: [{ name, in: "query", schema }, { name: "X-Id", in: "header", schema }], responses: { 200: { description: "OK" } } } } } });
    assert.deepEqual(await found(api({ customerId: {} }), api({}, query("customer_id"))), []);
    assert.deepEqual(await found(api({}, query("customerId")), api({}, query("customer_id"))), ["spelling customerId | customer_id"]);
    // They still are the same thing
    assert.deepEqual(await found(api({ customerId: { type: "string" } }), api({}, query("customer_id", { type: "integer" }))), ["type integer | string"]);
  });

  it("can be those of Swagger 2.0", async () => {
    const old = { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/t": { get: { parameters: [{ name: "x", in: "query", type: "integer" }], responses: { 200: { description: "OK" } } } } }, definitions: { T: { type: "object", properties: { y: { type: "integer" } } } } };
    assert.deepEqual(await found(old, api({ x: { type: "string" }, y: { type: "string" } })), ["type integer | string", "type integer | string"]);
  });

  it("can be of uploads in both", async () => {
    const old = { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/t": { post: { consumes: ["multipart/form-data"], parameters: [{ name: "file", in: "formData", type: "file" }], responses: { 200: { description: "OK" } } } } } };
    assert.deepEqual(await found(old, api({ file: { type: "string", format: "binary" } })), []);
    assert.deepEqual(await found(old, api({ file: { type: "integer" } })), ["type integer | string"]);
  });

  it("are in files that only a discriminator leads to, and a missing file is no silence", async () => {
    const host = new MemoryHost({
      "mem:///a.json": JSON.stringify(api({ kind: { type: "string" } }, { schemas: { Pet: { type: "object", discriminator: { propertyName: "kind", mapping: { dog: "./dog.json" } }, properties: { kind: { type: "string" } } } } })),
      "mem:///dog.json": JSON.stringify({ type: "object", properties: { ownerId: { type: "integer" } } }),
      "mem:///b.json": JSON.stringify(api({ ownerId: { type: "string" } })),
      "mem:///c.json": JSON.stringify(api({ ownerId: { type: "string" } }, { schemas: { Lost: { $ref: "./missing.json" } } })),
    });
    const of = (...ids: string[]) => readNames(ids.map((id) => ({ id, entry: `mem:///${id}.json` })), [openapiPack], host, { mayDiffer: { gone: "old" } });
    assert.deepEqual((await of("a", "b")).differences.map((d) => d.name), ["ownerId"]);
    const lost = await of("b", "c");
    assert.match(lost.apis[1]?.note ?? "", /only a part of it could be read: .*missing\.json/);
    assert.deepEqual([lost.apis[1]?.failed, lost.unused], [true, []]);
    // Also in a mapping, but the name of a schema is none
    const mapped = (to: string) => compare({ a: api({}, { schemas: { Pet: { discriminator: { propertyName: "kind", mapping: { dog: to } } } } }), b: api({}) });
    assert.deepEqual([(await mapped("./missing.json")).apis[0]?.failed, (await mapped("Dog")).apis[0]?.failed], [true, undefined]);
    // Other servers are never asked, which is no mistake
    const remote = await compare({ a: api({ x: { $ref: "https://schemas.example.com/money.json" } }), b: api({ x: { type: "string" } }) });
    assert.deepEqual([remote.apis[0]?.failed, remote.apis[0]?.note], [undefined, "1 reference to other servers not compared, as Apiward doesn't fetch them"]);
  });

  it("can change in the next version of an API", async () => {
    const files = { "mem:///v1.json": JSON.stringify(api({ x: { type: "integer" } })), "mem:///v2.json": JSON.stringify(api({ x: { type: "string" } })), "mem:///c.json": JSON.stringify(api({ x: { type: "string" } })) };
    const apis = [{ id: "v1" }, { id: "between", supersedes: "v1" }, { id: "v2", supersedes: "between" }, { id: "c" }];
    const of = async (...ids: string[]) => (await readNames(ids.map((id) => ({ id, entry: `mem:///${id}.json` })), [openapiPack], new MemoryHost(files), { apis })).differences.length;
    assert.deepEqual([await of("v1", "v2"), await of("v2", "c"), await of("v1", "v2", "c")], [0, 0, 1]);
  });

  it("aren't taken from examples, defaults and extensions", async () => {
    const data = { properties: { x: { type: "integer" } } };
    assert.deepEqual(await found(api({ y: { example: data, default: data, "x-more": data } }), api({ x: { type: "string" } })), []);
  });

  it("may differ if the config says why, and it says so when they don't", async () => {
    const report = await compare({ a: api({ x: { type: "string" } }), b: api({ x: { type: "integer" } }) }, { x: "history", gone: "old" });
    assert.deepEqual([report.differences.map((d) => d.reason), report.unused, report.shared], [["history"], ["gone"], 1]);
  });

  it("are read quickly, whatever the schemas are like", async () => {
    let deep: object = { type: "string" };
    for (let i = 0; i < 200; i++) deep = { anyOf: [deep] };
    const schemas = {
      Deep: { properties: { x: deep } }, Loop: { properties: { x: { $ref: "#/components/schemas/Loop/properties/x" } } },
      ...Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`T${i}`, { properties: { x: { type: "string", format: `f${i}` }, y: { anyOf: Array.from({ length: 30 }, (_, k) => ({ $ref: `#/components/schemas/T${(i + k) % 3000}` })) } } }])),
    };
    const docs = ["a", "b", "c"].map((id) => ({ id, graph: JSON.stringify(api({ x: { type: "integer" } }, { schemas })) }));
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": docs[0]?.graph ?? "" }));
    const names = quick("names", () => openapiPack.names!(graph, "3.1.0"));
    assert.ok(names.names.length > 3000);
    const { compareNames } = await import("../src/names.ts");
    const { differences } = quick("compare", () => compareNames(Array.from({ length: 300 }, (_, i) => ({ api: `a${i}`, names: i < 3 ? names.names : names.names.slice(0, 100) }))));
    assert.deepEqual(differences.map((d) => [d.name, d.kind, d.variants.length]), [["x", "type", 2]]);
    // Many combinations of types, which a name has in one API and not in the other
    const all14 = ["string", "integer", "boolean", "object", "array", ...["date", "date-time", "time", "duration", "uuid", "ipv4", "ipv6", "email", "uri"].map((f) => `string (${f})`)];
    const place = () => ({ uri: "mem:///a.json", pointer: "" });
    const many = Array.from({ length: 200 }, (_, k) => Array.from({ length: 900 }, (_, i) => ({ name: `n${k}`, in: "property" as const, types: ["number", ...all14.filter((_, b) => ((i >> b) & 1) === 1)], count: 1, place }))).flat();
    assert.equal(quick("compare types", () => compareNames([{ api: "a", names: many }, { api: "b", names: many }])).differences.length, 0);
    // Cycles through each other, where each one is read again from elsewhere
    const knot = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`K${i}`, { oneOf: [1, 7, 31].map((k) => ({ $ref: `#/components/schemas/K${(i * k + k) % 2000}` })), properties: { [`k${i}`]: { $ref: `#/components/schemas/K${(i * 3) % 2000}` } } }]));
    const knotted = await openapiPack.assemble("mem:///k.json", new MemoryHost({ "mem:///k.json": JSON.stringify(api({}, { schemas: knot })) }));
    assert.equal(quick("cycles", () => openapiPack.names!(knotted, "3.1.0")).names.length, 2000);
    // Many names below a long one
    const long = JSON.stringify(api({}, { schemas: { ["k".repeat(300_000)]: { properties: Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`p${i}`, { type: "string" }])) } } }));
    const below = await openapiPack.assemble("mem:///l.json", new MemoryHost({ "mem:///l.json": long }));
    const all = quick("long", () => openapiPack.names!(below, "3.1.0")).names;
    const wrong = quick("compare long", () => compareNames([{ api: "a", names: all }, { api: "b", names: all.map((n) => ({ ...n, types: ["integer"] })) }])).differences;
    assert.deepEqual([wrong.length, (wrong[0]?.variants[0]?.apis[0]?.pointer.length ?? 0) < 400], [20_000, true]);
  });
});

describe("apiward dictionary", () => {
  writeFileSync(join(dir, "a.json"), JSON.stringify(api({ customerId: { type: "string" }, status: { type: "string" } })));
  writeFileSync(join(dir, "b.json"), JSON.stringify(api({ customerId: { type: "integer" }, status: { type: "integer" } })));
  writeFileSync(join(dir, "c.graphql"), "type Query { a: String }\n");
  const config = (more: string) => writeFileSync(join(dir, ".apiward.yaml"), `${more}apis:\n  a: { entry: a.json }\n  b: { entry: b.json }\n`);

  it("lists them, and fails unless the config allows all", () => {
    const files = run("a.json", "b.json");
    assert.deepEqual([files.status, files.err], [1, ""]);
    assert.match(files.out, /^✖ customerId: another type in another API\n    integer: b\.json\n      b\.json#\/components\/schemas\/T\/properties\/customerId\n    string: a\.json\n/);
    assert.match(files.out, /\n2 APIs share 2 names: 2 differences\n$/);

    config("dictionary: { mayDiffer: { status: each has its own, customer_id: until version 2, other: x } }\n");
    const project = run();
    assert.equal(project.status, 0, project.out + project.err);
    assert.match(project.out, /· customerId may differ: until version 2\n· status may differ: each has its own\n/);
    assert.match(project.out, /other doesn't differ/);
    assert.doesNotMatch(run("--api", "a").out, /doesn't differ/);
    const named = run("a.json", "b.json", "--config", ".apiward.yaml");
    assert.deepEqual([named.status, /doesn't differ/.test(named.out)], [0, false]);
    run("--format", "json", "--output", "names.json");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "names.json"), "utf8")).unused, ["other"]);
  });

  it("says what it can't compare", () => {
    assert.match(run("a.json", "c.graphql").out, /c\.graphql: only the names of OpenAPI[\s\S]*Nothing to compare/);
    assert.equal(run("a.json", "none.json").status, 3);
    config("dictionary: { mayDiffer: { status: '' } }\n");
    assert.equal(run().status, 3);
  });

  it("still has its old name, with a note", () => {
    config("names: { mayDiffer: { status: a, customerId: b } }\ndictionary: { mayDiffer: { customerId: c } }\n");
    const old = cli("names");
    assert.deepEqual([old.status, old.err.split("\n").length], [0, 3], old.err);
    assert.match(old.err, /"apiward names" is now "apiward dictionary"[^]*names is now dictionary/);
    assert.match(old.out, /customerId may differ: c\n· status may differ: a/);
    assert.match(cli("names", "--help").out, /^apiward dictionary:/);
  });
});
