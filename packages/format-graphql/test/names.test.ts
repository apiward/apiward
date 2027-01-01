import assert from "node:assert/strict";
import { it } from "node:test";
import { at, MemoryHost } from "@apiward/engine";
import { cpuTime, within } from "../../engine/test/cpu-time.ts";
import { graphqlPack } from "../src/index.ts";

const namesOf = async (text: string) => {
  const graph = await graphqlPack.assemble("mem:///a.graphql", new MemoryHost({ "mem:///a.graphql": text }));
  return { graph, names: graphqlPack.names!(graph, graphqlPack.version(graph) as string).names };
};

it("has the fields and arguments with their types, and where they are", async () => {
  const { graph, names } = await namesOf(`schema { query: Root }
type Root { find(id: ID!, filter: Filter, first: Int = 1): [Customer!]! }
input Filter { city: String, near: Point }
scalar Point
scalar Int
enum Kind { A }
interface Node { id: ID! }
type Customer implements Node { "" id: ID!  "What they pay" total: Float kind: Kind! friends(first: Int): [Customer] best: Customer where: Point missing: Gone }
extend type Customer { "Later" total2: Boolean }
extend type Elsewhere { city: String }
`);
  assert.deepEqual(names.map((n) => [n.in, n.name, n.types?.join(), n.count, n.about]), [
    ["argument", "id", undefined, 1, undefined],
    ["argument", "filter", "object", 1, undefined],
    ["argument", "first", "integer", 2, undefined],
    ["field", "city", "string", 2, undefined],
    ["field", "near", undefined, 1, undefined],
    ["field", "id", undefined, 2, undefined],
    ["field", "total", "number", 1, "What they pay"],
    ["field", "kind", "string", 1, undefined],
    ["field", "friends", "array", 1, undefined],
    ["field", "best", "object", 1, undefined],
    ["field", "where", undefined, 1, undefined],
    ["field", "missing", undefined, 1, undefined],
    ["field", "total2", "boolean", 1, "Later"],
  ]);
  for (const n of names) for (let i = 0; i < n.count; i++) {
    const { uri, path } = n.place(i);
    assert.equal(path.at(-1), n.name);
    assert.notEqual(at(graph.documents.get(uri)!.root, path), undefined, n.name);
  }
});

it("reads large schemas in little time", async () => {
  const fields = Array.from({ length: 50_000 }, (_, i) => `f${i % 100}_${i}(first: Int, a${i}: ID): [String!]`).join(" ");
  const graph = await graphqlPack.assemble("mem:///a.graphql", new MemoryHost({ "mem:///a.graphql": `type A { ${fields} }` }));
  const start = cpuTime();
  const { names } = graphqlPack.names!(graph, "2025");
  within(cpuTime() - start, 5000, "names");
  assert.equal(names.length, 100_001);
});
