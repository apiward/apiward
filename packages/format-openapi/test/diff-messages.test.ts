import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffApis, MemoryHost } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

const api = (schema: object, openapi = "3.1.0") => ({ openapi, info: { title: "T", version: "1" }, paths: { "/a": { get: { parameters: [{ name: "limit", in: "query", schema }], responses: { "200": { description: "OK" } } } } } });

async function told(before: object, after: object, openapi?: string): Promise<string[]> {
  const load = (x: object) => openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(x) }));
  return diffApis(await load(api(before, openapi)), await load(api(after, openapi)), openapiPack).changes.map((c) => c.message);
}

describe("messages about changed values", () => {
  const value = 'the query parameter "limit" of GET /a';
  for (const [before, after, message, openapi] of [
    [{ maximum: 10 }, { maximum: 5 }, `The maximum of ${value} was lowered from 10 to 5`],
    [{ minLength: 1 }, { minLength: 3 }, `The minLength of ${value} was raised from 1 to 3`],
    [{}, { maximum: 5 }, `T${value.slice(1)} now has a maximum of 5`],
    [{ exclusiveMaximum: 5 }, {}, `T${value.slice(1)} no longer has an exclusiveMaximum of 5`],
    [{ minimum: 0 }, { minimum: 0, exclusiveMinimum: true }, `T${value.slice(1)} no longer allows the minimum itself`, "3.0.3"],
    [{ multipleOf: 5 }, { multipleOf: 10 }, `T${value.slice(1)} must now be a multiple of 10 instead of 5`],
    [{}, { multipleOf: 5 }, `T${value.slice(1)} must now be a multiple of 5`],
    [{ pattern: "a" }, { pattern: "b" }, `The pattern of ${value} changed from "a" to "b"`],
    [{ format: "date" }, { format: "date-time" }, `The format of ${value} changed from "date" to "date-time"`],
    [{ default: 1 }, { default: 2 }, `The default of ${value} changed from 1 to 2`],
    [{}, { default: 2 }, `T${value.slice(1)} now has the default 2`],
    [{}, { not: { const: 1 } }, `T${value.slice(1)} now has \`not\``],
  ] as const) {
    it(message, async () => assert.deepEqual(await told({ type: typeOf(before, after), ...before }, { type: typeOf(before, after), ...after }, openapi), [message]));
  }

  it("two limits of one value stay two changes", async () => {
    assert.deepEqual((await told({ type: ["string", "array"], maxLength: 9, maxItems: 9 }, { type: ["string", "array"], maxLength: 5, maxItems: 5 })).sort(), [`The maxItems of ${value} was lowered from 9 to 5`, `The maxLength of ${value} was lowered from 9 to 5`]);
  });
});

function typeOf(...schemas: object[]): string {
  return schemas.some((s) => "minLength" in s || "pattern" in s || "format" in s) ? "string" : "integer";
}
