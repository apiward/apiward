/** Files that only the `mapping` of a discriminator names: the variants of a schema that they extend. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { check, diffApis, MemoryHost } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

type Files = Record<string, unknown>;
const hostOf = (files: Files) => new MemoryHost(Object.fromEntries(Object.entries(files).map(([name, doc]) => [`mem:///${name}`, typeof doc === "string" ? doc : JSON.stringify(doc)])));
const api = (schema: object, more: object = {}, openapi = "3.1.0") => ({
  openapi, info: { title: "A", version: "1" }, ...more,
  paths: { "/pet": { get: { responses: { 200: { description: "OK", content: { "application/json": { schema } } } } } } },
});
const pet = (mapping: object, more: object = {}) => ({ type: "object", required: ["kind"], properties: { kind: { type: "string" } }, discriminator: { propertyName: "kind", mapping, ...more } });
const dog = (type: string, parent = "Pet.json") => ({ allOf: [{ $ref: parent }, { type: "object", properties: { size: { type } } }] });
const split = (type = "string", mapping: object = { dog: "Dog.json" }): Files => ({ "a.json": api({ $ref: "Pet.json" }), "Pet.json": pet(mapping), "Dog.json": dog(type) });

const issuesOf = async (files: Files) => {
  const { apis } = await check([{ id: "a", entry: "mem:///a.json" }], { packs: [openapiPack], host: hostOf(files) });
  return apis[0]!.issues.filter((i) => i.ruleId.startsWith("oas")).map((i) => `${i.ruleId.split("/")[1]} ${i.message}`);
};
const changes = async (before: Files, after: Files) => {
  const [b, a] = [await openapiPack.assemble("mem:///a.json", hostOf(before)), await openapiPack.assemble("mem:///a.json", hostOf(after))];
  return diffApis(b, a, openapiPack, { lineage: "same-version", today: "2026-01-01" }).changes.map((c) => `${c.class} ${c.kind}`);
};

describe("a file that only a mapping names", () => {
  it("is part of the API", async () => {
    assert.deepEqual(await issuesOf(split()), []);
    const { documents } = await openapiPack.assemble("mem:///a.json", hostOf(split()));
    assert.deepEqual([...documents.keys()], ["mem:///a.json", "mem:///Pet.json", "mem:///Dog.json"]);
  });

  it("is checked", async () => {
    assert.match((await issuesOf(split("strin"))).join("\n"), /^schema-valid allOf\[1\]\.properties\.size\.type: must be one of/);
    assert.match((await issuesOf({ ...split(), "Dog.json": { allOf: [{ $ref: "Gone.json" }] } })).join("\n"), /^ref-resolvable Cannot resolve \$ref "Gone\.json"/);
  });

  it("is reported once if it isn't there", async () => {
    const found = await issuesOf(split("string", { dog: "Dog.json", cat: "Cat.json" }));
    assert.deepEqual(found.map((x) => x.split(" ")[0]), ["discriminator-mapping-valid"]);
    assert.match(found[0]!, /"cat" points to "Cat\.json"/);
  });

  it("can have several schemas, and be the default of 3.2", async () => {
    const files = { "a.json": api({ $ref: "s.json#/Pet" }, {}, "3.2.0"), "s.json": { Pet: pet({ dog: "d.json#/Dog" }, { defaultMapping: "Other.json" }) }, "d.json": { Dog: dog("strin", "s.json#/Pet") }, "Other.json": dog("strin", "s.json#/Pet") };
    assert.equal((await issuesOf(files)).filter((x) => x.startsWith("schema-valid")).length, 2);
  });

  it("isn't looked for in data, or for the name of a component", async () => {
    const example = { discriminator: { mapping: { a: "Data.json" } } };
    const files = { "a.json": api({ $ref: "#/components/schemas/Pet" }, { components: { schemas: { Pet: { ...pet({ dog: "Dog" }), example }, Dog: dog("string", "#/components/schemas/Pet") } }, "x-a": example }) };
    const asked: string[] = [];
    const host = hostOf(files);
    await openapiPack.assemble("mem:///a.json", { readText: (uri) => (asked.push(uri), host.readText(uri)) });
    assert.deepEqual(asked, ["mem:///a.json"]);
  });

  it("is compared, also with a description in one file", async () => {
    const bundle = (type: string) => ({ "a.json": api({ $ref: "#/components/schemas/Pet" }, { components: { schemas: { Pet: pet({ dog: "#/components/schemas/Dog" }), Dog: dog(type, "#/components/schemas/Pet") } } }) });
    for (const [before, after] of [[split(), split("integer")], [bundle("string"), split("integer")], [split(), bundle("integer")], [bundle("string"), bundle("integer")]] as const) assert.deepEqual(await changes(before, after), ["breaking type-changed"]);
    assert.deepEqual(await changes(split(), split()), []);
    assert.deepEqual(await changes(bundle("string"), split()), []);
  });

  it("can name itself and its parent", async () => {
    const files = (type: string) => ({ ...split(type), "Dog.json": { ...dog(type), discriminator: { propertyName: "kind", mapping: { dog: "Dog.json", pet: "Pet.json" } } } });
    assert.deepEqual(await issuesOf(files("string")), []);
    assert.deepEqual(await changes(files("string"), files("integer")), ["breaking type-changed"]);
  });
});
