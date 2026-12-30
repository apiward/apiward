import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryHost } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { differentPlaces, PlacesProblem } from "../src/drift-places.ts";
import { cpuTime, within } from "./slow-input.ts";

it("text made to be slow: thousands of schemas that each extend the next, with other names", async () => {
  const chain = (name: string) => {
    const schemas: Record<string, object> = { [`${name}8000`]: { type: "object" } };
    for (let i = 0; i < 8000; i++) schemas[`${name}${i}`] = { allOf: [{ $ref: `#/components/schemas/${name}${i + 1}` }] };
    const content = { "application/json": { schema: { $ref: `#/components/schemas/${name}0` } } };
    const text = JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { "200": { description: "OK", content } } } } }, components: { schemas } });
    return openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": text }));
  };
  const [before, after] = [await chain("A"), await chain("B")];
  const start = cpuTime();
  assert.throws(() => differentPlaces(before, after, true), PlacesProblem);
  within(cpuTime() - start, 20_000);
});

it("text made to be slow: schemas with thousands of names, or thousands of the same parent", async () => {
  const COUNT = 6000;
  const many = <T>(make: (n: number) => T): T[] => Array.from({ length: COUNT }, (_, n) => make(n));
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const pet = { type: "object", discriminator: { propertyName: "kind" } };
  const cases: Record<string, (name: string) => { used: (n: number) => object; schemas: object }> = {
    names: (name) => ({ used: () => ref(`${name}0`), schemas: { Real: { allOf: [ref("Pet")] }, Pet: pet, ...Object.fromEntries(many((n) => [`${name}${n}`, ref("Real")])) } }),
    parents: (name) => ({ used: (n) => ref(`${name}${n}`), schemas: { Big: { allOf: many(() => ref("Other")) }, Other: { type: "object" }, ...Object.fromEntries(many((n) => [`${name}${n}`, { allOf: [ref("Big")] }])) } }),
  };
  for (const [what, make] of Object.entries(cases)) {
    const read = (name: string) => {
      const { used, schemas } = make(name);
      const content = { "application/json": { schema: { type: "object", properties: Object.fromEntries(many((n) => [`p${n}`, used(n)])) } } };
      const text = JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { "200": { description: "OK", content } } } } }, components: { schemas } });
      return openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": text }));
    };
    const [before, after] = [await read("A"), await read("B")];
    const start = cpuTime();
    assert.throws(() => differentPlaces(before, after, true), PlacesProblem, what);
    within(cpuTime() - start, 20_000, what);
  }
});
