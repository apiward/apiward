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
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [MAIN, "names", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

/** An API with these properties, and more parts if needed. */
const api = (properties: object, more: object = {}) => ({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: {}, components: { schemas: { T: { type: "object", properties }, ...((more as any).schemas ?? {}) } }, ...((more as any).paths ? { paths: (more as any).paths } : {}) });
const compare = async (docs: Record<string, unknown>, mayDiffer?: Record<string, string>) => {
  const files = Object.fromEntries(Object.entries(docs).map(([id, doc]) => [`mem:///${id}.json`, JSON.stringify(doc)]));
  return readNames(Object.keys(docs).map((id) => ({ id, entry: `mem:///${id}.json` })), [openapiPack], new MemoryHost(files), mayDiffer);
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
      [{ type: ["string", "object"] }, { type: "object" }], [{ type: "string" }, {}], [{ type: "string" }, true], [{ type: "string" }, { $ref: "#/nowhere" }], [{ type: "string" }, { type: "null" }],
      [{ oneOf: [{ type: "string" }, {}] }, { type: "integer" }], [{ properties: {} }, { type: "object" }], [{ allOf: [{}, { type: "string" }] }, { type: "string" }],
    ]) assert.deepEqual(await x(...pair), [], JSON.stringify(pair));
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
    assert.deepEqual(differences.map((d) => [d.name, d.kind, d.variants.length]), [["x", "type", 50]]);
  });
});

describe("apiward names", () => {
  writeFileSync(join(dir, "a.json"), JSON.stringify(api({ customerId: { type: "string" }, status: { type: "string" } })));
  writeFileSync(join(dir, "b.json"), JSON.stringify(api({ customerId: { type: "integer" }, status: { type: "integer" } })));
  writeFileSync(join(dir, "c.graphql"), "type Query { a: String }\n");
  const config = (more: string) => writeFileSync(join(dir, ".apiward.yaml"), `${more}apis:\n  a: { entry: a.json }\n  b: { entry: b.json }\n`);

  it("lists them, and fails unless the config allows all", () => {
    const files = run("a.json", "b.json");
    assert.deepEqual([files.status, files.err], [1, ""]);
    assert.match(files.out, /^✖ customerId: another type in another API\n    integer: b\.json\n      b\.json#\/components\/schemas\/T\/properties\/customerId\n    string: a\.json\n/);
    assert.match(files.out, /\n2 APIs share 2 names: 2 differences\n$/);

    config("names: { mayDiffer: { status: each has its own, customer_id: until version 2, other: x } }\n");
    const project = run();
    assert.equal(project.status, 0, project.out + project.err);
    assert.match(project.out, /· customerId may differ: until version 2\n· status may differ: each has its own\n/);
    assert.match(project.out, /other doesn't differ/);
    assert.doesNotMatch(run("--api", "a").out, /doesn't differ/);
    run("--format", "json", "--output", "names.json");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "names.json"), "utf8")).unused, ["other"]);
  });

  it("says what it can't compare", () => {
    assert.match(run("a.json", "c.graphql").out, /c\.graphql: only the names of OpenAPI[\s\S]*Nothing to compare/);
    assert.equal(run("a.json", "none.json").status, 3);
    config("names: { mayDiffer: { status: '' } }\n");
    assert.equal(run().status, 3);
  });
});
