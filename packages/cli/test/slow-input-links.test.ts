import { definitionAt, MemoryHost, usesOf } from "@apiward/engine";
import { graphqlPack } from "@apiward/format-graphql";
import { linksOf, openapiPack } from "@apiward/format-openapi";
import assert from "node:assert/strict";
import { it } from "node:test";
import { quick } from "./slow-input.ts";

it("finds very many references that are very deep, without writing out where each of them is", async () => {
  const count = 100_000;
  const many = Array.from({ length: count }, (_, i) => `"p${i}":{"$ref":"#/components/schemas/A"}`).join(",");
  const deep = '{"properties":{"x":'.repeat(400) + `{"properties":{${many}}}` + "}}".repeat(400);
  const text = `{"openapi":"3.1.0","info":{"title":"A","version":"1"},"paths":{},"components":{"schemas":{"A":{"type":"string"},"Deep":${deep}}}}`;
  const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": text }));
  const before = process.memoryUsage().heapUsed;
  const uses = quick("references", () => {
    const links = linksOf(graph, "3.1.0");
    return usesOf(links, definitionAt(links, "mem:///a.json", text.indexOf('"A":{') + 1)!);
  });
  assert.equal(uses.length, count);
  // Their pointers would be 80 million steps
  assert.ok(process.memoryUsage().heapUsed - before < 300_000_000);
});

it("finds the definition among very many deep ones that a $dynamicRef can lead to", async () => {
  const count = 50_000;
  const many = Array.from({ length: count }, (_, i) => `"p${i}":{"$dynamicAnchor":"a"}`).join(",");
  const deep = '{"properties":{"x":'.repeat(400) + `{"properties":{${many}}}` + "}}".repeat(400);
  const text = `{"openapi":"3.1.0","info":{"title":"A","version":"1"},"paths":{},"components":{"schemas":{"One":{"$dynamicRef":"#a"},"Deep":${deep}}}}`;
  const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": text }));
  const uses = quick("references", () => {
    const links = linksOf(graph, "3.1.0");
    return usesOf(links, definitionAt(links, "mem:///a.json", text.indexOf(`"p${count - 1}":{`) + 1)!);
  });
  assert.equal(uses.length, 1);
});

it("finds the references of a GraphQL schema with very many types, directives and extensions", async () => {
  const count = 20_000;
  const each = (make: (i: number) => string) => Array.from({ length: count }, (_, i) => make(i)).join("\n");
  const text = `directive @d on OBJECT | FIELD_DEFINITION\n${each((i) => `type T${i} @d { a(x: [Int]): [T${(i + 1) % count}!]! @d }\ndirective @e${i} on OBJECT`)}\nunion U = ${each((i) => `| T${i}`)}\n${each(() => "extend type Gone { a: Int }")}\ntype L { a: ${"[".repeat(900)}T1 ${"#".repeat(100_000)}\n${"]".repeat(900)} }`;
  const graph = await graphqlPack.assemble("mem:///a.graphql", new MemoryHost({ "mem:///a.graphql": text }));
  const uses = quick("references", () => {
    const links = graphqlPack.links!(graph, undefined);
    return usesOf(links, definitionAt(links, "mem:///a.graphql", text.lastIndexOf("type T1 ") + 6)!);
  });
  assert.equal(uses.length, 3);
});

it("looks at very many GraphQL operations with long lists of directives", async () => {
  const count = 20_000;
  const uses = Array.from({ length: count }, (_, i) => `@d${i}`).join(" ");
  const text = `type Query ${uses} {\n${Array.from({ length: count }, (_, i) => ` q${i}(a: Int): Int @x`).join("\n")}\n many: Int ${uses}\n}\n`;
  const graph = await graphqlPack.assemble("mem:///a.graphql", new MemoryHost({ "mem:///a.graphql": text }));
  let missing = 0;
  quick("attributes", () => graphqlPack.attributes!(graph, "2025", (o) => void (o.directive!("auth") || missing++), () => {}, new Set(["query"])));
  assert.equal(missing, count + 1);
});
