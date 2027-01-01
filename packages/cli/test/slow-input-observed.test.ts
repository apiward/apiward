import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffApis, MemoryHost, TrafficCheck, type ApiGraph, type Exchange } from "@apiward/engine";
import { graphqlPack } from "@apiward/format-graphql";
import { openapiPack } from "@apiward/format-openapi";
import { sortTraffic } from "../src/verify/apis.ts";
import { quick } from "./slow-input.ts";

const list = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const read = (paths: object, schemas: object) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas } }) }));
const answer = (schema: object) => ({ get: { responses: { 200: { description: "", content: { "application/json": { schema } } } } } });
const exchange = (path: string, answerBody: string): Exchange => ({ at: "line 1", method: "GET", path, query: "", headers: {}, body: "", status: 200, answerHeaders: { "content-type": "application/json" }, answerBody });

function observe(what: string, before: ApiGraph, after: ApiGraph, exchanges: readonly Exchange[]) {
  const traffic = openapiPack.traffic!(before, "3.1.0");
  const usage = traffic.usage();
  const check = new TrafficCheck(before, traffic);
  // What the comparison takes has limits of its own
  sortTraffic(exchanges.slice(0, 1), [{ id: "a", version: "3.1.0", pack: openapiPack, graph: before, check }], undefined);
  check.usage = usage;
  quick(`count: ${what}`, () => sortTraffic(exchanges, [{ id: "a", version: "3.1.0", pack: openapiPack, graph: before, check }], undefined), 5000);
  const plain = diffApis(before, after, openapiPack);
  const { changes, toolErrors } = quick(`say: ${what}`, () => diffApis(before, after, openapiPack, { usage }), 8000);
  assert.deepEqual(toolErrors, []);
  assert.equal(changes.length, plain.changes.length);
  assert.ok(changes.length > 0 && changes.every((c) => c.observed !== undefined), what);
}

describe("text made to be slow: what recorded traffic uses", () => {
  it("what traffic uses: schemas that all lead to each other, in thousands of operations", async () => {
    const n = 1000;
    const paths = Object.fromEntries(list(n, (i) => [`/p${i}`, answer(ref(`S${i}`))]));
    const schemas = (more: object) => Object.fromEntries(list(n, (i) => [`S${i}`, { type: "object", properties: { ...Object.fromEntries(list(30, (k) => [`p${k}`, ref(`S${(i * 7 + k * k + 1) % n}`)])), ...more } }]));
    observe("a net of schemas", await read(paths, schemas({ x: { type: "string" } })), await read(paths, schemas({})), list(n, (i) => exchange(`/p${i}`, '{"p1":{"p2":{"x":"1"}}}')));
  });

  it("what traffic uses: thousands of operations behind chains of references that all have parameters", async () => {
    const responses = { 200: { description: "" } };
    const items = Object.fromEntries(list(32, (i) => [`I${i}`, i === 31 ? { get: { responses }, additionalOperations: Object.fromEntries(list(1000, (k) => [`M${k}`, { responses }])) } : { $ref: `#/components/pathItems/I${i + 1}`, parameters: [{ name: `p${i}`, in: "query", schema: ref("S") }] }]));
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.2.0", info: { title: "A", version: "1" }, paths: Object.fromEntries(list(500, (i) => [`/p${i}`, { $ref: "#/components/pathItems/I0" }])), components: { pathItems: items, schemas: { S: { type: "string" } } } }) }));
    const traffic = openapiPack.traffic!(graph, "3.2.0");
    const check = new TrafficCheck(graph, traffic);
    const usage = (check.usage = traffic.usage());
    sortTraffic([{ ...exchange("/p1", ""), query: "p1=a" }], [{ id: "a", version: "3.2.0", pack: openapiPack, graph, check }], undefined);
    // Without diffApis, which has a limit for such paths
    const before = graph.resolve(graph.entry!, "#/components/schemas/S")!;
    const observed = quick("a chain of path items", () => usage.observed({ kind: "type-changed", direction: "input", subject: "", message: "", before }, []), 5000);
    assert.equal(observed?.status, "seen");
  });

  it("what traffic uses: bodies and schemas with very many parts", async () => {
    const x = (more: boolean) => (more ? { x: { type: "string" } } : {});
    const schemas = (more: boolean) => ({
      Deep: { type: "object", properties: { next: ref("Deep"), ...x(more) } },
      All: { type: "object", allOf: list(300, (i) => ({ properties: { [`p${i}`]: {}, all: ref("All") } })), properties: x(more) },
      Any: { type: "object", anyOf: list(300, (i) => ({ properties: { [`p${i}`]: {}, any: ref("Any") } })), properties: x(more) },
      Circle: { allOf: [ref("Circle"), ref("Other")], properties: x(more) },
      Other: { allOf: [ref("Circle")] },
      Wide: { type: "array", items: { type: "object", properties: { ...Object.fromEntries(list(5000, (i) => [`w${i}`, {}])), ...x(more) } } },
      Rest: { type: "object", additionalProperties: ref("Rest"), properties: x(more) },
    });
    const paths = Object.fromEntries(Object.keys(schemas(true)).map((name) => [`/${name}`, answer(ref(name))]));
    const [before, after] = [await read(paths, schemas(true)), await read(paths, schemas(false))];
    const nest = (key: string, n: number) => `${`{"${key}":`.repeat(n)}{}${"}".repeat(n)}`;
    const bodies: [string, string][] = [
      ["Deep", nest("next", 900)],
      ["Deep", nest("next", 200_000)],
      ["All", nest("all", 900)],
      ["Any", nest("any", 900)],
      ["Circle", "{}"],
      ["Wide", `[${list(100_000, () => "{}").join()}]`],
      ["Wide", `[${`{${list(5000, (i) => `"w${i}":1`).join()}}`}]`],
      ["Rest", `{${list(200_000, (i) => `"k${i}":{}`).join()}}`],
    ];
    for (const [name, body] of bodies) observe(`${name} with ${body.length} characters`, before, after, [exchange(`/${name}`, body)]);
  });

  it("what traffic uses: GraphQL types with many interfaces, and as many different queries", async () => {
    const n = 2000;
    const fields = list(n, (i) => `f${i}(a: Int): Int`).join(" ");
    const schema = (more: string) => `${list(n, (i) => `interface I${i} { id: Int }`).join("\n")}\ntype T implements ${list(n, (i) => `I${i}`).join(" & ")} { id: Int ${more} }\ntype Query { t: T }\n`;
    const load = (text: string) => graphqlPack.assemble("mem:///a.graphql", new MemoryHost({ "mem:///a.graphql": text }));
    const [before, after] = [await load(schema(fields)), await load(schema(""))];
    const traffic = graphqlPack.traffic!(before, "2025");
    const usage = traffic.usage();
    const check = new TrafficCheck(before, traffic);
    check.usage = usage;
    const circle = "fragment a on T { ...b id } fragment b on T { ...a id }";
    const asks = list(n, (i) => ({ ...exchange("/graphql", '{"data":{"t":{"id":1}}}'), method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: `{ t { f${i} f${(i * 7) % n}(a: 1) ...a } } ${circle}` }) }));
    quick("count: queries", () => sortTraffic(asks, [{ id: "a", version: "2025", pack: graphqlPack, graph: before, check }], undefined), 5000);
    assert.equal(usage.summary()?.requests, n);
    const { changes } = quick("say: queries", () => diffApis(before, after, graphqlPack, { usage }), 8000);
    assert.equal(changes.filter((c) => c.observed?.status === "seen").length, n);
  });

  it("what the queries of a client use: thousands that share fragments and large input types", async () => {
    const n = 2000;
    const text = `type Query { ${list(n, (i) => `q${i}(a: I${i}): Int`).join(" ")} t: Query }\n${list(n, (i) => `input I${i} { a: I${(i + 1) % n} b: Int }`).join("\n")}\n`;
    const graph = await graphqlPack.assemble("mem:///a.graphql", new MemoryHost({ "mem:///a.graphql": text }));
    const queries = list(n, (i) => `query A${i}($v: I${i}) { q${i}(a: $v) ...f${i} } fragment f${i} on Query { t { ...f${(i + 1) % n} } }`);
    const files = queries.map((q, i) => ({ uri: `mem:///${i}.graphql`, text: q }));
    // Each query has all fragments: that grows with the square, until the budget ends it
    quick("queries in files", () => graphqlPack.queries!(graph, files), 15_000);
    quick("queries in a manifest", () => graphqlPack.queries!(graph, [{ uri: "mem:///m.json", text: JSON.stringify(Object.fromEntries(queries.map((q, i) => [i, q]))) }]), 8000);
  });
});
