import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffApis, MemoryHost } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { cpuTime, MB, quick } from "./slow-input.ts";

describe("text made to be slow: changes", () => {
  it("changed values that are huge or deep, in a schema that thousands of operations share", async () => {
    const each = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
    const deep = (n: number, inside: unknown) => each(n, () => 0).reduce<unknown>((x) => [x], inside);
    // In a shared parameter, a change is reported for each operation
    const api = (n: number, schema: object) =>
      JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: Object.fromEntries(each(n, (i) => [`/p${i}`, { get: { parameters: [{ $ref: "#/components/parameters/P" }], responses: { 200: { description: "OK" } } } }])), components: { parameters: { P: { name: "p", in: "query", schema } } } });
    const shapes: Record<string, [operations: number, make: (x: string) => object, withDetails: boolean]> = {
      "a default just below the limit": [5000, (x) => ({ default: x.repeat(4900) }), true],
      "a huge default": [200, (x) => ({ default: Object.fromEntries(each(50_000, (i) => [`${x}${i}`, i])) }), false],
      "a deep default": [5000, (x) => ({ default: deep(400, x) }), false],
      "a huge pattern": [1000, (x) => ({ pattern: x.repeat(500_000) }), false],
      "a long enum with all values changed": [20, (x) => ({ enum: each(10_000, (i) => `${x}${i}`) }), true],
      "an enum of huge values": [1000, (x) => ({ enum: each(5, (i) => `${x}${i}`.repeat(50_000)) }), false],
    };
    for (const [what, [n, make, withDetails]] of Object.entries(shapes)) {
      const host = new MemoryHost({ "mem:///a.json": api(n, make("a")), "mem:///b.json": api(n, make("b")) });
      const [before, after] = [await openapiPack.assemble("mem:///a.json", host), await openapiPack.assemble("mem:///b.json", host)];
      const start = cpuTime();
      const { changes, toolErrors } = quick(what, () => diffApis(before, after, openapiPack), 10_000);
      if (process.env["SHOW"]) console.log(what, Math.round(cpuTime() - start));
      assert.deepEqual(toolErrors, [], what);
      assert.ok(changes.length >= n, what);
      const details = changes.flatMap((c) => c.details ?? []);
      assert.equal(details.length > 0, withDetails, what);
      const size = details.reduce((sum, d) => sum + [d.before, d.after].reduce<number>((n, v) => n + (JSON.stringify(v)?.length ?? 0), 0), 0);
      assert.ok(size <= 2 * MB, `${what}: ${size} characters`);
      // The first changes are the ones that keep theirs
      assert.ok(changes.slice(0, details.length).every((c) => c.details !== undefined), what);
    }
  });

  it("changed descriptions: a long one that became thousands, and schemas that all meet each other", async () => {
    const load = (api: object) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, ...api }) }));
    const paths = (response: (i: number) => object) => Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`/a${i}`, { get: { responses: { 200: response(i) } } }]));
    const [was, is] = [await load({ paths: paths(() => ({ $ref: "#/components/responses/r" })), components: { responses: { r: { description: "x ".repeat(MB / 2) } } } }), await load({ paths: paths((i) => ({ description: `${i}` })) })];
    const { changes } = quick("long", () => diffApis(was, is, openapiPack, { descriptions: true }));
    const texts = changes.filter((c) => c.text !== undefined);
    assert.equal(texts.length, 3000);
    assert.ok(texts.every((c) => (c.text?.before?.length ?? 0) <= 10_001 && c.message.length < 500));

    // Each level refers twice to the next one, by other names in the two versions
    const levels = (n: number, text: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, { description: text, properties: { a: { $ref: `#/components/schemas/s${(i + 1) % n}` }, b: { $ref: `#/components/schemas/s${(i + 2) % n}` } } }]));
    const api = (n: number, text: string) => load({ paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/s0" } } } } } } } }, components: { schemas: levels(n, text) } });
    const [b, a] = [await api(101, "x"), await api(100, "x")];
    quick("pairs", () => diffApis(b, a, openapiPack, { descriptions: true }));
    const [d, c] = [await api(161, "x".repeat(5000)), await api(160, "y".repeat(5000))];
    const found = quick("texts", () => diffApis(d, c, openapiPack, { descriptions: true }), 4000); // up to the limit, which takes a while
    assert.deepEqual([found.toolErrors, found.changes.map((x) => x.message)], [[], ["Too many summaries and descriptions changed, or can be compared with each other, so none of them are listed"]]);
    // Long texts that only differ at their end, and in each schema
    const ends = (n: number, text: string) => load({ paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/s0" } } } } } } } }, components: { schemas: Object.fromEntries(Object.entries(levels(n, "")).map(([k, v]) => [k, { ...v, description: `${"x".repeat(40_000)}${text}${k}` }])) } });
    const [g, h] = [await ends(101, "a"), await ends(100, "b")];
    quick("ends", () => diffApis(g, h, openapiPack, { descriptions: true }));

    // A long chain of schemas that aren't components
    const chain = (n: number, t: string) => load({ paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: { $ref: "#/x-s/s0" } } } } } } } }, "x-s": Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, { description: t, properties: { next: i + 1 < n ? { $ref: `#/x-s/s${i + 1}` } : {} } }])) });
    const [e, f] = [await chain(6000, "x"), await chain(6000, "y")];
    const { changes: all } = quick("chain", () => diffApis(e, f, openapiPack, { descriptions: true }));
    assert.equal(all.length, 6000);
    assert.ok(all.every((x) => x.message.length < 200));
  });

  it("conditions and variants inside each other, thousands of times", async () => {
    const each = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const load = (schemas: object) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: ref("S0") } } } } } } }, components: { schemas } }) }));
    const chain = (n: number, link: (next: object, i: number) => object, last: object) => Object.fromEntries(each(n, (i) => [`S${i}`, i === n - 1 ? last : link(ref(`S${i + 1}`), i)]));
    const shapes: Record<string, (max: number) => object> = {
      not: (maxLength) => chain(5000, (next) => ({ not: next }), { maxLength }),
      if: (maxLength) => chain(3000, (next) => ({ if: next, then: next }), { maxLength }),
      dependentSchemas: (maxLength) => chain(3000, (next) => ({ dependentSchemas: { a: next } }), { maxLength }),
      "properties between them": (maxLength) => chain(3000, (next) => ({ not: { properties: { a: next } } }), { maxLength }),
      oneOf: (maxLength) => chain(2000, (next) => ({ oneOf: [next, { type: "integer" }] }), { type: "string", maxLength }),
      ...Object.fromEntries([0, 1, 30, 2998].map((to) => [`a circle to S${to}`, (maxLength: number) => chain(3000, (next) => ({ not: next }), { not: ref(`S${to}`), maxLength })])),
      "many at the end of a long one": (maxLength) => ({ ...chain(400, (next) => ({ not: next }), { dependentSchemas: Object.fromEntries(each(5000, (i) => [`d${i}`, ref(`D${i}`)])) }), ...Object.fromEntries(each(5000, (i) => [`D${i}`, { maxLength: i === 4999 ? maxLength : i }])) }),
    };
    for (const [what, make] of Object.entries(shapes)) {
      const [b, same, a] = [await load(make(5)), await load(make(5)), await load(make(6))];
      const { changes, toolErrors } = quick(what, () => diffApis(b, a, openapiPack));
      assert.deepEqual([toolErrors, changes.length], [[], what === "if" ? 2 : 1], what);
      assert.deepEqual(quick(`${what}, unchanged`, () => diffApis(b, same, openapiPack)).changes, [], what);
    }
  });

  it("a property that is defined twice in each of thousands of schemas is an error, and doesn't crash", async () => {
    const load = (n: number, description: string) => {
      const schemas = Object.fromEntries(Array.from({ length: n }, (_, i) => [`S${i}`, { allOf: [{ properties: { a: { $ref: `#/components/schemas/S${(i + 1) % n}`, title: description } } }, { properties: { a: { type: "object", title: description } } }] }]));
      const paths = { "/a": { get: { responses: { 200: { description, content: { "application/json": { schema: { $ref: "#/components/schemas/S0" } } } } } } } };
      return openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas } }) }));
    };
    const few = diffApis(await load(100, "a"), await load(100, "b"), openapiPack);
    assert.deepEqual([few.toolErrors, few.changes], [[], []]);
    const [b, a] = [await load(10_000, "a"), await load(10_000, "b")];
    assert.match(quick("twice", () => diffApis(b, a, openapiPack)).toolErrors.join(), /chains that are too long/);
  });

  it("a condition next to very many changes", async () => {
    const load = (x: string, maxLength: number) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: { enum: Array.from({ length: 130_000 }, (_, i) => `${x}${i}`), not: { maxLength } } } } } } } } } }) }));
    const [b, a] = [await load("a", 1), await load("b", 2)];
    const { changes, toolErrors } = quick("many", () => diffApis(b, a, openapiPack), 12_000);
    assert.deepEqual([toolErrors, changes.length], [[], 260_001]);
  });

  it("variants with long chains, in another order and with other names", async () => {
    const load = (of: (i: number) => string, order: number[]) => {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      const chains = order.flatMap((i) => Array.from({ length: 110 }, (_, k) => [`${of(i)}x${k}`, k === 109 ? { maxLength: i } : { not: ref(`${of(i)}x${k + 1}`) }]));
      return openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: { oneOf: order.map((i) => ref(`${of(i)}x0`)) } } } } } } } }, components: { schemas: Object.fromEntries(chains) } }) }));
    };
    const order = Array.from({ length: 30 }, (_, i) => i);
    const [b, a] = [await load((i) => `A${i}`, order), await load((i) => `B${i}`, [...order].reverse())];
    const { changes, toolErrors } = quick("variants", () => diffApis(b, a, openapiPack), 6000);
    assert.deepEqual([toolErrors, changes], [[], []]);
  });

  it("many changes in the inline schemas of many operations are all listed", async () => {
    const schema = (n: number) => Array.from({ length: 8 }, (_, i) => i).reduce<object>((inner, i) => ({ type: "object", properties: { [`l${i}`]: inner } }), { type: "object", properties: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`p${i}`, { type: "string", maxLength: n, minLength: 10 - n, pattern: `^${n}` }])) });
    const load = (n: number) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`/a${i}`, { get: { responses: { 200: { description: "", content: { "application/json": { schema: schema(n) } } } } } }])) }) }));
    const { changes, toolErrors } = diffApis(await load(8), await load(9), openapiPack);
    assert.deepEqual([toolErrors, changes.length], [[], 200 * 60 * 3]);
  });

  it("thousands of levels that aren't components", async () => {
    const N = 64_000;
    const load = (own: object) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { 200: { description: "", content: { "application/json": { schema: { $ref: "#/x-s/S0" } } } } } } } }, "x-s": Object.fromEntries(Array.from({ length: N }, (_, i) => [`S${i}`, { ...own, ...(i < N - 1 ? { properties: { next: { $ref: `#/x-s/S${i + 1}` } } } : {}) }])) }) }));
    const [a, b, c, d] = [await load({ description: "a" }), await load({ description: "b" }), await load({ maxLength: 1 }), await load({ maxLength: 2 })];
    assert.deepEqual(quick("descriptions", () => diffApis(a, b, openapiPack), 10_000).changes, []);
    // Each change has the whole way to it, which would be billions of names
    assert.match(quick("changes", () => diffApis(c, d, openapiPack), 4000).toolErrors[0] ?? "", /too many/);
  });

  it("path items with a $ref to each other and more next to it", async () => {
    const n = 5000;
    const each = (make: (i: number) => object) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/p${i}`, make(i)]));
    const responses = { 200: { description: "OK" } };
    const parameter = (i: number) => ({ name: `q${i}`, in: "query", type: "string" });
    const shapes: Record<string, object> = {
      "a chain": each((i) => (i === 0 ? { get: { responses } } : { $ref: `#/paths/~1p${i - 1}`, parameters: [parameter(i)] })),
      "a shared one with many parameters": { ...each(() => ({ $ref: "#/paths/~1all", "x-a": 1 })), "/all": { parameters: Array.from({ length: n }, (_, i) => parameter(i)), get: { responses }, put: { responses } } },
      "a shared operation with many parameters": { ...each(() => ({ $ref: "#/paths/~1all" })), "/all": { get: { parameters: Array.from({ length: n }, (_, i) => parameter(i)), responses } } },
      "the same with more next to the reference": { ...each(() => ({ $ref: "#/paths/~1all", "x-a": 1 })), "/all": { get: { parameters: Array.from({ length: n }, (_, i) => parameter(i)), responses } } },
      "a shared operation with many answers": { ...each(() => ({ $ref: "#/paths/~1all" })), "/all": { get: { responses: Object.fromEntries(Array.from({ length: n }, (_, i) => [`x${i}`, { description: "" }])) } } },
    };
    for (const [what, paths] of Object.entries(shapes)) for (const version of [{ swagger: "2.0" }, { openapi: "3.1.0" }]) {
      const load = (title: string) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ ...version, info: { title, version: "1" }, paths }) }));
      const [before, after] = [await load("A"), await load("B")];
      const start = cpuTime();
      const { toolErrors } = quick(`${what}, ${JSON.stringify(version)}`, () => diffApis(before, after, openapiPack), 5000);
      if (process.env["SHOW"]) console.log(what, JSON.stringify(version), Math.round(cpuTime() - start));
      assert.deepEqual(toolErrors, ["the operations have too many path items to compare them all"], what);
    }
  });

  it("a path item of Swagger 2.0 with a huge number of parameters", async () => {
    const each = (n: number, make: (i: number) => object) => Array.from({ length: n }, (_, i) => make(i));
    const field = (name: string) => ({ name, in: "formData", type: "string" });
    const load = (title: string, paths: object) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ swagger: "2.0", info: { title, version: "1" }, paths }) }));
    const shapes: Record<string, object> = {
      "more than a call can have arguments": { "/p": { parameters: [{ name: "b", in: "body", schema: {} }, ...each(200_000, () => ({}))], post: { responses: {} } } },
      "form fields of the path and of the operation": { "/p": { parameters: each(20_000, (i) => field(`f${i}`)), post: { parameters: each(20_000, (i) => field(`g${i}`)), responses: {} } } },
    };
    for (const [what, paths] of Object.entries(shapes)) {
      const [before, after] = [await load("A", paths), await load("B", paths)];
      const start = cpuTime();
      const { changes } = quick(what, () => diffApis(before, after, openapiPack), 8000);
      if (process.env["SHOW"]) console.log(what, Math.round(cpuTime() - start));
      assert.deepEqual(changes, [], what);
    }
  });

  it("path items with a $ref that is lost in one version", async () => {
    const n = 3000;
    const each = (make: (i: number) => object, key = (i: number) => `/p${i}`) => Object.fromEntries(Array.from({ length: n }, (_, i) => [key(i), make(i)]));
    const responses = { 200: { description: "OK" } };
    const load = (api: object, more: Record<string, string> = {}) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, ...api }), ...more }));
    const big = { paths: each(() => ({ $ref: "missing.json", post: { requestBody: { $ref: "#/components/requestBodies/Big" }, responses } })), components: { requestBodies: { Big: { content: { "application/json": { schema: { type: "object", properties: each(() => ({}), (i) => `n${i}`) } } } } } } };
    const chain = (broken: number, to: string) => ({
      paths: each(() => ({ get: { responses, callbacks: { c: { $ref: "#/components/callbacks/C" } } } })),
      components: { callbacks: { C: { "{$url}": { $ref: "#/components/pathItems/i0", post: { responses } } } }, pathItems: each((i) => ({ $ref: i === broken ? to : `#/components/pathItems/i${i + 1}`, "x-a": 1 }), (i) => `i${i}`) },
    });
    const shapes: Record<string, [before: object, after: object, more?: Record<string, string>]> = {
      "a huge body": [big, big, { "mem:///missing.json": "{}" }],
      "a shared callback with a long chain": [chain(n - 1, "a-missing.json"), chain(n / 2, "b-missing.json")],
    };
    for (const [what, [b, a, more]] of Object.entries(shapes)) {
      const [before, after] = [await load(b), await load(a, more)];
      const start = cpuTime();
      quick(what, () => diffApis(before, after, openapiPack), 3000);
      if (process.env["SHOW"]) console.log(what, Math.round(cpuTime() - start));
    }
  });
});
