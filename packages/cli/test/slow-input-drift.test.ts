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
