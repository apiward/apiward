import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryHost, type ApiGraph, type Node } from "@apiward/engine";
import { graphqlPack } from "@apiward/format-graphql";
import { openapiPack } from "@apiward/format-openapi";
import { compareWithPublished, DriftProblem, driftText, fetchPublished } from "../src/drift.ts";
import { differentPlaces } from "../src/drift-places.ts";
import { cpuTime, quick, within } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-drift-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const api = (schema: object = { type: "string" }, more: object = {}) => ({
  openapi: "3.1.0", info: { title: "A", version: "1" }, ...more,
  paths: { "/a": { get: { responses: { 200: { description: "OK", content: { "application/json": { schema } } } } } } },
});
const URL_ = "https://api.example.com/openapi";
const compare = (published: unknown, reviewed: Record<string, unknown> = { "a.json": api() }, ignore: readonly string[] = []) =>
  compareWithPublished(
    { id: "a", entry: "mem:///a.json" },
    { url: URL_, text: typeof published === "string" ? published : JSON.stringify(published), digest: "sha256:0" },
    [openapiPack],
    new MemoryHost(Object.fromEntries(Object.entries(reviewed).map(([name, doc]) => [`mem:///${name}`, JSON.stringify(doc)]))),
    { today: "2026-01-01", root: "mem:///", ignore },
  );
/** Like `quick`, for what isn't done when it returns. */
const quickly = async (what: string, run: () => Promise<unknown>, most = 4000) => {
  const start = cpuTime();
  await run();
  const ms = cpuTime() - start;
  within(ms, most, what);
};
const problem = (about: RegExp) => (err: unknown) => err instanceof DriftProblem && about.test(err.message);

/** Not `spawnSync`: the server that it asks is in this process. */
const run = (args: readonly string[], env: Record<string, string> = {}) =>
  new Promise<{ status: number | null; out: string; err: string }>((done) => {
    const proc = spawn(process.execPath, [MAIN, "drift", ...args], { cwd: dir, env: { ...process.env, NO_COLOR: "1", ...env } });
    let [out, err] = ["", ""];
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err += d));
    proc.on("close", (status) => done({ status, out, err }));
  });

async function serving(answer: RequestListener, use: (url: string) => Promise<void>) {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

describe("what is published is what was reviewed", () => {
  it("however it is written", async () => {
    for (const text of [JSON.stringify(api(), null, 4), 'paths: { /a: { get: { responses: { "200": { content: { application/json: { schema: { type: string } } }, description: OK } } } } }\ninfo: { version: "1", title: A }\nopenapi: 3.1.0\n']) {
      const report = await compare(text);
      assert.deepEqual([report.same, report.places], [true, { count: 0, first: [] }]);
      assert.equal(driftText(report), `a and ${URL_}\n  sha256:0\n\n✔ What is published is what was reviewed\n`);
    }
  });

  it("or differs for clients", async () => {
    const report = await compare(api({ type: "integer" }));
    assert.equal(report.same, false);
    assert.ok(report.result.changes.some((c) => c.class === "breaking"));
    assert.deepEqual(report.places.first, ["/paths/~1a/get/responses/200/content/application~1json/schema/type"]);
    assert.match(driftText(report), /✖ breaking [^]*1 place with another value:[^]*✖ What is published isn't/);
  });

  it("or differs only where no client looks", async () => {
    const report = await compare(api(undefined, { "x-owner": "team" }));
    assert.deepEqual([report.same, report.result.changes, report.places], [false, [], { count: 1, first: ["/x-owner"] }]);
  });

  it("also if both refer to the same remote file, which isn't fetched", async () => {
    // Also on the computer that publishes it
    for (const $ref of ["https://other.example.com/x.json", "https://api.example.com/x.json"]) {
      const remote = api({ $ref });
      assert.equal((await compare(remote, { "a.json": remote })).same, true);
      assert.equal((await compare(remote)).same, false);
    }
  });

  describe("if the reviewed one has several files", () => {
    const X = { type: "object", properties: { n: { type: "string", example: "a" } } };
    const op = { "x-kong-plugin-key-auth": { enabled: true } };
    const withOp = (doc: ReturnType<typeof api>, more: object) => ({ ...doc, paths: { "/a": { get: { ...doc.paths["/a"].get, ...more } } } });
    const files = {
      "a.json": withOp(api({ $ref: "x.json" }, { tags: { $ref: "tags.json" }, components: { schemas: { E: { type: "object", example: { $ref: "pet.json" } } } } }), op),
      "x.json": X,
      "tags.json": [{ name: "t" }],
    };
    const E = { type: "object", example: { $ref: "pet.json" } };
    const bundle = (schema: object, schemas: object = {}, more: object = {}) => withOp(api(schema, { tags: [{ name: "t" }], components: { schemas: { E, ...schemas } }, ...more }), op);

    it("and the published one has the content in place of the references, or in its components", async () => {
      for (const doc of [bundle(X), bundle({ $ref: "#/components/schemas/x" }, { x: X }), bundle({ $ref: "#/components/schemas/x" }, { x: { ...X, properties: { n: { $ref: "#/components/schemas/n" } } }, n: X.properties.n })]) {
        const report = await compare(doc, files);
        assert.deepEqual([report.same, report.places, report.result.changes], [true, { count: 0, first: [] }, []]);
      }
    });

    it("and anything differs", async () => {
      const other = { ...X, properties: { n: { type: "string", example: "b" } } };
      const cases: [object, string][] = [
        [bundle(other), "/paths/~1a/get/responses/200/content/application~1json/schema/properties/n/example"],
        [bundle({ $ref: "#/components/schemas/x" }, { x: other }), "/components/schemas/x/properties/n/example"],
        [bundle(X, { unused: X }), "/components/schemas/unused"],
        [bundle(X, {}, { servers: [{ url: "https://b.example.com" }] }), "/servers"],
        [bundle(X, {}, { tags: [{ name: "u" }] }), "/tags/0/name"],
        [withOp(bundle(X), { "x-kong-plugin-key-auth": { enabled: false } }), "/paths/~1a/get/x-kong-plugin-key-auth/enabled"],
      ];
      for (const [doc, place] of cases) assert.deepEqual(await compare(doc, files).then((x) => [x.same, x.places]), [false, { count: 1, first: [place] }], place);
    });

    it("and refers to itself in a circle, or by a text", async () => {
      const node = (next: string) => ({ type: "object", properties: { next: { $ref: next } } });
      const circle = { "a.json": api({ $ref: "node.json" }), "node.json": node("node.json") };
      assert.equal((await compare(api({ $ref: "#/components/schemas/N" }, { components: { schemas: { N: node("#/components/schemas/N") } } }), circle)).same, true);
      // One round more, and a circle of nothing but references
      assert.equal((await compare(api(node("#/components/schemas/N"), { components: { schemas: { N: node("#/components/schemas/N") } } }), circle)).same, true);
      assert.equal((await compare(api({ $ref: "#/components/schemas/N" }, { components: { schemas: { N: { $ref: "#/components/schemas/N" } } } }), circle)).same, false);
      const pets = (dog: string) => ({ oneOf: [{ $ref: dog }], discriminator: { propertyName: "kind", mapping: { dog } } });
      const dog = "#/components/schemas/Dog";
      const split = { "a.json": api(pets("dog.json")), "dog.json": X };
      assert.equal((await compare(api(pets(dog), { components: { schemas: { Dog: X } } }), split)).same, true);
      assert.equal((await compare(api({ ...pets(dog), discriminator: { propertyName: "kind", mapping: { dog: "#/components/schemas/Cat" } } }, { components: { schemas: { Dog: X, Cat: { type: "integer" } } } }), split)).same, false);
    });

    it("and a component is there that nothing leads to", async () => {
      // The reviewed one has the same text, which leads nowhere there
      const S = "#/components/schemas/S";
      const split = { "a.json": api({ $ref: "x.json" }, { "x-t": S }), "x.json": X };
      assert.deepEqual((await compare(api(X, { "x-t": S, components: { schemas: { S: { type: "integer" } } } }), split)).places, { count: 1, first: ["/components/schemas/S"] });
    });

    it("and one place is counted once, however many references lead to it", async () => {
      const doc = (type: string, z: object) => api({ oneOf: [{ $ref: "#/components/schemas/X" }, { $ref: "#/components/schemas/X", description: "D" }] }, { components: { schemas: { X: { type }, Z: z } } });
      const { places } = await compare(doc("integer", X), { "a.json": doc("string", { $ref: "x.json" }), "x.json": X });
      assert.deepEqual([places.count, places.first.length], [1, 1]);
    });

    it("and what is beside a reference is beside another one", async () => {
      const split = { "a.json": api({ $ref: "m.json" }), "m.json": { $ref: "x.json", description: "D" }, "x.json": X };
      const published = (description: string) => api({ $ref: "#/components/schemas/x", description }, { components: { schemas: { x: X } } });
      assert.equal((await compare(published("D"), split)).same, true);
      assert.equal((await compare(published("E"), split)).same, false);
    });

    it("and a discriminator takes the names of the variants", async () => {
      const Cat = { type: "integer" };
      const either = (one: string, two: string, mapping?: object, key = "oneOf") => ({ [key]: [{ $ref: one }, { $ref: two }], discriminator: { propertyName: "kind", ...(mapping !== undefined ? { mapping } : {}) } });
      const published = (dog: string, mapping?: object, key?: string) => api(either(`#/components/schemas/${dog}`, "#/components/schemas/Cat", mapping, key), { components: { schemas: { [dog]: X, Cat } } });
      const split = (mapping?: object, key?: string) => ({ "a.json": api(either("Dog.json", "Cat.json", mapping, key)), "Dog.json": X, "Cat.json": Cat });
      for (const key of ["oneOf", "anyOf"]) {
        assert.equal((await compare(published("Dog", undefined, key), split(undefined, key))).same, true);
        assert.deepEqual((await compare(published("Hound", undefined, key), split(undefined, key))).places, { count: 1, first: [`/paths/~1a/get/responses/200/content/application~1json/schema/${key}/0`] });
      }
      // The mapping has the name
      assert.equal((await compare(published("Hound", { dog: "#/components/schemas/Hound" }), split({ dog: "Dog.json" }))).same, true);
      // It still names the file
      assert.equal((await compare(published("Dog", { dog: "Dog.json" }), split({ dog: "Dog.json" }))).same, false);
    });

    it("and a discriminator takes the names of the schemas that extend its parent", async () => {
      const pet = (mapping?: object) => ({ type: "object", properties: { kind: { type: "string" } }, discriminator: { propertyName: "kind", ...(mapping !== undefined ? { mapping } : {}) } });
      const extend = (parent: string) => ({ allOf: [{ $ref: parent }, { type: "object", properties: { bark: { type: "string" } } }] });
      const c = (name: string) => `#/components/schemas/${name}`;
      const published = (dog: string, parent: object = pet(), schema: object = { $ref: c(dog) }) => api(schema, { components: { schemas: { [dog]: extend(c("Pet")), Pet: parent } } });
      const split = (parent: object = pet(), schema: object = { $ref: "Dog.json" }) => ({ "a.json": api(schema), "Dog.json": extend("Pet.json"), "Pet.json": parent });
      const renamed = { count: 1, first: [c("Hound").slice(1)] };
      assert.equal((await compare(published("Dog"), split())).same, true);
      assert.deepEqual((await compare(published("Hound"), split())).places, renamed);
      // The mapping has the name, or that of another one
      assert.equal((await compare(published("Hound", pet({ dog: c("Hound") })), split(pet({ dog: "Dog.json" })))).same, true);
      assert.deepEqual((await compare(published("Hound", pet({ pet: c("Pet") })), split(pet({ pet: "Pet.json" })))).places, renamed);
      // Without a discriminator, no client sends it
      assert.equal((await compare(published("Hound", { type: "object" }), split({ type: "object" }))).same, true);
      // Also through another one, and twice
      const puppy = (name: string, dog: string) => ({ [name]: extend(dog) });
      const deep = (name: string) => api({ type: "array", items: { $ref: c(name) } }, { components: { schemas: { ...puppy(name, c("Dog")), Dog: extend(c("Pet")), Pet: pet() } } });
      const files = { ...split(pet(), { type: "array", items: { $ref: "Puppy.json" } }), "Puppy.json": extend("Dog.json") };
      assert.deepEqual([(await compare(deep("Puppy"), files)).same, (await compare(deep("Whelp"), files)).places], [true, { count: 1, first: [c("Whelp").slice(1)] }]);
      // A variant that extends its parent too is one difference
      const both = (parent: string, dog: string) => ({ oneOf: [{ $ref: dog }], discriminator: { propertyName: "kind" }, properties: { x: { $ref: parent } } });
      assert.equal((await compare(published("Hound", pet(), both(c("Pet"), c("Hound"))), split(pet(), both("Pet.json", "Dog.json")))).places?.count, 1);
      // The description itself can have a name for the file, and a bundle one for what is behind that
      const named = (schema: object) => ({ ...split(), "a.json": api(schema, { components: { schemas: { Hound: { $ref: "Dog.json" } } } }) });
      for (const schema of [{ $ref: "Dog.json" }, { $ref: c("Hound") }]) {
        assert.equal((await compare(published("Hound"), named(schema))).same, true);
        assert.equal((await compare(published("Dog"), named(schema))).same, false);
      }
      const behind = api({ $ref: c("Hound") }, { components: { schemas: { Hound: { $ref: c("dog_file") }, dog_file: extend(c("Pet")), Pet: pet() } } });
      assert.equal((await compare(behind, named({ $ref: c("Hound") }))).same, true);
      // The names are those of the whole description, also for what is left out of the comparison
      for (const [dog, differs] of [["Hound", false], ["Dog", true]] as const) assert.deepEqual((await compare(published(dog), named({ $ref: "Dog.json" }), ["/paths/~1a"])).ignored, [{ pointer: "/paths/~1a", differs }]);
      // In Swagger 2.0, clients can send the name of the parent too
      const two = (ref: string, definitions?: object) => ({ swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/a": { get: { responses: { "200": { description: "OK", schema: { $ref: ref } } } } } }, ...(definitions !== undefined ? { definitions } : {}) });
      const animal = { type: "object", required: ["kind"], properties: { kind: { type: "string" } }, discriminator: "kind" };
      for (const [name, same] of [["Pet", true], ["Animal", false]] as const)
        assert.equal((await compare(two(`#/definitions/${name}`, { [name]: animal }), { "a.json": two("Pet.json"), "Pet.json": animal })).same, same, name);
      // Written in place, it has no name
      const inPlace = api(extend(c("Pet")), { components: { schemas: { Pet: pet() } } });
      assert.equal((await compare(inPlace, split())).places?.count, 1);
      assert.equal((await compare(published("Dog"), split(pet(), extend("Pet.json")))).places?.count, 1);
      // Extends itself
      const loop = { "a.json": api({ $ref: "Dog.json" }), "Dog.json": extend("Dog.json") };
      assert.equal((await compare(api({ $ref: c("Hound") }, { components: { schemas: { Hound: extend(c("Hound")) } } }), loop)).same, true);
    });

    it("and only a discriminator names a file", async () => {
      const pet = (dog: string) => ({ type: "object", discriminator: { propertyName: "kind", mapping: { dog } } });
      const dog = (parent: string, more: object = {}) => ({ allOf: [{ $ref: parent }], ...more });
      const split = { "a.json": api({ $ref: "Pet.json" }), "Pet.json": pet("Dog.json"), "Dog.json": dog("Pet.json") };
      const published = (more?: object) => api({ $ref: "#/components/schemas/Pet" }, { components: { schemas: { Pet: pet("#/components/schemas/Dog"), Dog: dog("#/components/schemas/Pet", more) } } });
      assert.equal((await compare(published(), split)).same, true);
      assert.deepEqual((await compare(published({ title: "D" }), split)).places.first, ["/components/schemas/Dog/title"]);
      // The name of a component, and a file with a space
      const plain = { ...published(), components: { schemas: { Pet: pet("Dog"), Dog: dog("#/components/schemas/Pet") } } };
      assert.equal((await compare(plain, split)).same, true);
      assert.equal((await compare(published(), { "a.json": split["a.json"], "Pet.json": pet("Big Dog.json"), "Big%20Dog.json": dog("Pet.json"), "Big Dog.json": dog("Pet.json") })).same, true);
      const { "Dog.json": _, ...without } = split;
      await assert.rejects(compare(published(), without), problem(/names Dog\.json in a discriminator, which can't be found/));
    });

    it("and what is beside a reference doesn't replace what it leads to", async () => {
      const B = { type: "object", required: ["id"], properties: { id: { type: "string" } } };
      const own = { type: "object", properties: { b: { type: "integer" } } };
      const split = { "a.json": api({ $ref: "b.json", ...own }), "b.json": B };
      assert.equal((await compare(api({ ...B, ...own }), split)).same, false);
      assert.equal((await compare(api({ $ref: "#/components/schemas/B", ...own }, { components: { schemas: { B } } }), split)).same, true);
      const short = { "a.json": api({ $ref: "s.json", minLength: 3 }), "s.json": { type: "string", minLength: 5 } };
      assert.equal((await compare(api({ type: "string", minLength: 3 }), short)).same, false);
      // Also beside one that leads to no object
      const any = { "a.json": api({ $ref: "any.json", type: "string" }), "any.json": true };
      const published = (type: string) => api({ $ref: "#/components/schemas/Any", type }, { components: { schemas: { Any: true } } });
      assert.deepEqual([(await compare(published("string"), any)).same, (await compare(published("integer"), any)).same], [true, false]);
    });

    it("and the entries beside a reference count", async () => {
      const split = { "a.json": api({ $ref: "x.json", description: "own" }), "x.json": X };
      assert.equal((await compare(api({ ...X, description: "own" }), split)).same, true);
      assert.equal((await compare(api({ ...X, description: "other" }), split)).same, false);
      assert.equal((await compare(api({ $ref: "#/components/schemas/X", description: "other" }, { components: { schemas: { X } } }), split)).same, false);
    });
  });

  it("with the same content, wherever its references lead", async () => {
    // Data that looks like a reference, a file that nobody has, and the file itself by its name
    for (const [i, doc] of [api({ type: "object", example: { $ref: "pet.json" } }), api({ $ref: "gone.json" }), { ...api({ $ref: "a.json#/components/schemas/X" }), components: { schemas: { X: { type: "string" } } } }].entries()) {
      for (const text of [JSON.stringify(doc), JSON.stringify(doc, null, 2), `# YAML\n${JSON.stringify(doc)}`]) assert.equal((await compare(text, { "a.json": doc })).same, true, `${i} ${text}`);
      const { info, ...rest } = doc;
      const other = await compare({ ...rest, info: { ...info, version: "2" } }, { "a.json": doc });
      assert.deepEqual([other.same, other.places.first, other.result.changes.map((c) => c.kind)], [false, ["/info/version"], i === 1 ? ["reference-unresolved"] : []], String(i));
    }
  });

  it("for GraphQL too", async () => {
    const graphql = (reviewed: string, text: string) => compareWithPublished({ id: "a", entry: "mem:///a.graphql" }, { url: "https://api.example.com/schema", text, digest: "" }, [graphqlPack], new MemoryHost({ "mem:///a.graphql": reviewed }), { today: "2026-01-01", root: "mem:///" });
    const query = "type Query { a: Int }";
    const long = `${"# made by a tool\n".repeat(400)}${query}`;
    assert.equal((await graphql(long, long)).same, true);
    assert.equal((await graphql(query, long)).same, true);
    for (const twice of [`${query} type Query { secret: String }`, "type Query { a: Int a: String }", `${query} extend type Query { b: Int } extend type Query { c: Int }`]) {
      assert.equal((await graphql(query, twice)).same, false, twice);
      assert.equal((await graphql(twice, twice)).same, true, twice);
    }
    // A string isn't a value of an enum
    const withDefault = (value: string) => `enum E { R } type Query { a(e: E = ${value}): Int }`;
    assert.deepEqual([(await graphql(withDefault("R"), withDefault("R"))).same, (await graphql(withDefault("R"), withDefault('"R"'))).same], [true, false]);
    assert.equal((await graphql(`"About" ${query}`, `"""About""" ${query}`)).same, true);
    // Without a file name that says what it is, and with the format in the config
    const named = (text: string) => compareWithPublished({ id: "a", entry: "mem:///a.txt", format: "graphql" }, { url: "https://api.example.com/schema", text, digest: "" }, [graphqlPack], new MemoryHost({ "mem:///a.txt": long }), { today: "2026-01-01", root: "mem:///" });
    assert.deepEqual([(await named(long)).same, (await named(`${long} type A { b: Int }`)).same], [true, false]);
    for (const page of ["", " \n", "<html>Sign in</html>", '{"error":"no"}']) await assert.rejects(graphql(query, page), DriftProblem, page);
  });

  it("is never said of something that can't be read", async () => {
    for (const text of ["", "<html><body>Sign in</body></html>", "{}", "[]", '{"error":"no"}']) await assert.rejects(compare(text), problem(/has no openapi description/), text);
    await assert.rejects(compare(JSON.stringify(api()).slice(0, -9)), problem(/can't be compared/));
    const page = { url: "https://api.example.com/schema.graphql", text: "<html>Sign in</html>", digest: "" };
    await assert.rejects(compareWithPublished({ id: "a", entry: "mem:///a.graphql" }, page, [graphqlPack], new MemoryHost({ "mem:///a.graphql": "type Query { a: Int }" }), { today: "2026-01-01", root: "mem:///" }), problem(/schema\.graphql can't be read/));
    await assert.rejects(compare(api({ $ref: "x.json" }), { "a.json": api({ $ref: "x.json" }), "x.json": { type: "string" } }), problem(/refers to x\.json, which isn't fetched; publish it as one file/));
    await assert.rejects(compare(api(), {}), DriftProblem);
  });

  it("is never said if a file of the reviewed one is missing or broken", async () => {
    const reviewed = api({ type: "object", properties: { x: { $ref: "x.json" } } });
    const published = api({ type: "object", properties: { x: { type: "integer" } } });
    assert.equal((await compare(published, { "a.json": reviewed })).same, false);
    assert.equal((await compare(published, { "a.json": { ...reviewed, components: { schemas: { Y: { $ref: "y.json" } } } }, "y.json": {} })).same, false);
    const host = new MemoryHost({ "mem:///a.json": JSON.stringify(reviewed), "mem:///x.json": '{"type"' });
    await assert.rejects(compareWithPublished({ id: "a", entry: "mem:///a.json" }, { url: URL_, text: JSON.stringify(published), digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///" }), problem(/^a can't be read completely/));
  });

  it("is never said of a repeated key, which tools read differently", async () => {
    const twice = JSON.stringify(api()).replace(/}$/, ',"paths":{}}');
    await assert.rejects(compare(twice), problem(/Duplicate key "paths"/));
    const host = new MemoryHost({ "mem:///a.json": twice });
    const published = (text: string) => compareWithPublished({ id: "a", entry: "mem:///a.json" }, { url: URL_, text, digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///" });
    await assert.rejects(published(JSON.stringify(api())), problem(/^a can't be read completely/));
    assert.equal((await published(twice)).same, true);
  });

  it("says where in the published one a change is", async () => {
    const { result } = await compare(api({ type: "integer" }));
    assert.deepEqual(result.changes.map((c) => [c.before?.uri, c.after?.uri]), [["a.json", URL_]]);
  });

  it("without following what a published file refers to on this computer", async () => {
    for (const $ref of ["mem:///x.json", "file:///x.json"]) {
      const { same, result } = await compare(api({ $ref }), { "a.json": api({ type: "integer" }), "x.json": { type: "integer" } });
      assert.deepEqual([same, result.changes.map((c) => c.kind)], [false, ["reference-lost"]], $ref);
    }
  });
});

describe("places with another value", () => {
  const placesOf = async (a: unknown, b: unknown) => (await compare(api(undefined, { "x-a": b }), { "a.json": api(undefined, { "x-a": a }) })).places;

  it("are counted, and the first ones named", async () => {
    assert.deepEqual(await placesOf({ a: [1, 2], b: null, "c/d": 1 }, { a: [1, 3], b: {}, e: 1 }), { count: 4, first: ["/x-a/a/1", "/x-a/b", "/x-a/c~1d", "/x-a/e"] });
    for (const [a, b] of [[[1], [1, 2]], [{}, []], [1, "1"], [null, false]]) assert.deepEqual(await placesOf(a, b), { count: 1, first: ["/x-a"] });
    const many = await placesOf({}, Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i])));
    assert.deepEqual([many.count, many.first.length, many.first[0]], [50, 20, "/x-a/k0"]);
  });

  it("aren't missed for names that every object has", async () => {
    assert.deepEqual((await placesOf({}, JSON.parse('{"__proto__":1,"toString":2}'))).first, ["/x-a/__proto__", "/x-a/toString"]);
  });

  it("are found for numbers that JavaScript rounds, but not for another way to write them", async () => {
    const text = (n: string) => JSON.stringify(api(undefined, { "x-a": 0 })).replace('"x-a":0', `"x-a":${n}`);
    const same = async (a: string, b: string) => {
      const host = new MemoryHost({ "mem:///a.json": text(a) });
      return (await compareWithPublished({ id: "a", entry: "mem:///a.json" }, { url: URL_, text: text(b), digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///" })).same;
    };
    for (const [a, b] of [["9007199254740993", "9007199254740992"], ["9223372036854775807", "9223372036854775806"], ["0.1", "0.10000000000000000001"]] as const) assert.equal(await same(a, b), false, `${a} ${b}`);
    for (const [a, b] of [["1", "1.0"], ["100", "1e2"], ["1.50", "15E-1"], ["0", "0.0"], ["9223372036854775807", "9.223372036854775807e18"]] as const) assert.equal(await same(a, b), true, `${a} ${b}`);
  });

  it("aren't what YAML writes in its own way", async () => {
    const yaml = (more: string) => `openapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths: {}\n${more}`;
    const same = async (reviewed: string, more: object) => {
      const { paths: _, ...rest } = api(undefined, more);
      const host = new MemoryHost({ "mem:///a.yaml": yaml(reviewed) });
      return (await compareWithPublished({ id: "a", entry: "mem:///a.yaml" }, { url: URL_, text: JSON.stringify({ ...rest, paths: {} }), digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///" })).same;
    };
    assert.deepEqual([await same("x-a: 0x10", { "x-a": 16 }), await same("x-a: 0o20", { "x-a": 16 }), await same("x-a: 0x10", { "x-a": 17 })], [true, true, false]);
    const [n, m] = [{ b: 1, c: 1 }, { c: 2, d: 2 }];
    const merged = "x-n: &n { b: 1, c: 1 }\nx-m: &m { c: 2, d: 2 }\nx-a: { <<: [*n, *m], b: 3 }";
    assert.equal(await same(merged, { "x-n": n, "x-m": m, "x-a": { b: 3, c: 1, d: 2 } }), true);
    assert.equal(await same(merged, { "x-n": n, "x-m": m, "x-a": { b: 1, c: 1, d: 2 } }), false);
    assert.equal(await same('x-a: { "<<": { b: 1 } }', { "x-a": { b: 1 } }), false);
  });

  it("are found quickly in a hostile description", async () => {
    const range = { file: "mem:///a", start: 0, end: 0 };
    const nested = (end: number) => {
      let node: Node = { kind: "scalar", value: end, range };
      for (let i = 0; i < 100_000; i++) node = { kind: "array", items: [node], range };
      return node;
    };
    const wide = (by: number): Node => ({ kind: "object", entries: Array.from({ length: 100_000 }, (_, i) => ({ key: `k${i}`, keyRange: range, value: { kind: "scalar", value: i + by, range } })), range });
    const graph = (root: Node): ApiGraph => ({ entry: { uri: "mem:///a", text: "", root }, documents: new Map(), diagnostics: [], resolve: () => undefined });
    for (const follow of [true, false]) {
      quick("deep", () => assert.equal(differentPlaces(graph(nested(1)), graph(nested(2)), follow).count, 1));
      quick("wide", () => assert.equal(differentPlaces(graph(wide(0)), graph(wide(1)), follow).count, 100_000));
    }
  });

  it("are found quickly below a long path", async () => {
    const range = { file: "mem:///a", start: 0, end: 0 };
    const object = (entries: [string, Node][]): Node => ({ kind: "object", entries: entries.map(([key, value]) => ({ key, keyRange: range, value })), range });
    const deep = (names: number) => {
      let node = object(Array.from({ length: names }, (_, i) => [`k${i}`, object([])]));
      for (let i = 0; i < 2000; i++) node = object([["a", node]]);
      return { entry: { uri: "mem:///a", text: "", root: node }, documents: new Map(), diagnostics: [], resolve: () => undefined };
    };
    const [a, b] = [deep(0), deep(50_000)];
    quick("long path", () => assert.equal(differentPlaces(a, b, true).count, 50_000));
  });

  it("don't need a deep stack for aliases in aliases", async () => {
    const levels = Array.from({ length: 20 }, (_, i) => `  k${i}: &a${i} ${"[".repeat(900)}${i === 0 ? "1" : `*a${i - 1}`}${"]".repeat(900)}`).join("\n");
    const text = `openapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths: {}\nx-a:\n${levels}\n`;
    const split = { "a.json": api({ $ref: "x.json" }), "x.json": { type: "string" } };
    for (const reviewed of [undefined, split]) await quickly("aliases", async () => assert.equal((await compare(text, reviewed)).same, false));
  });

  it("are found quickly where references lead in circles", async () => {
    // Each round of the reviewed one meets another schema of the published one
    const ring = (n: number, name: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}${i}`, { type: "object", properties: { a: { $ref: `#/components/schemas/${name}${(i + 1) % n}` }, b: { $ref: `#/components/schemas/${name}${(i * 7 + 3) % n}` } } }]));
    const doc = (n: number, name: string, more: object = {}) => api({ $ref: `#/components/schemas/${name}0` }, { components: { schemas: { ...ring(n, name), ...more } } });
    const reviewed = { "a.json": doc(101, "A", { X: { $ref: "x.json" } }), "x.json": {} };
    // One schema in the place of very many isn't a circle
    const sites = Array.from({ length: 30_000 }, () => ({ type: "object", properties: { n: { type: "string" } } }));
    const split = { "a.json": api(undefined, { "x-a": sites, "x-b": { $ref: "x.json" } }), "x.json": sites[0] };
    const one = api(undefined, { "x-a": sites.map(() => ({ $ref: "#/components/schemas/S" })), "x-b": sites[0], components: { schemas: { S: sites[0] } } });
    await quickly("one schema", async () => assert.equal((await compare(one, split)).same, true));
    // More pairs than anybody needs: it gives up before they fill the memory
    const many = JSON.stringify(doc(12_000, "B"));
    await quickly("many pairs", () => assert.rejects(compare(many, reviewed), problem(/in circles in too many ways/)));
    await quickly("circles", async () => assert.equal((await compare(doc(1500, "B"), { "a.json": doc(7, "A", { X: { $ref: "x.json" } }), "x.json": {} })).same, false));
  });
});

describe("what is left out", () => {
  it("doesn't count, but is named", async () => {
    const { info, ...rest } = api({ type: "integer" }, { servers: [{ url: "https://a.example.com" }] });
    const published = { ...rest, info: { ...info, version: "2" } };
    const ignore = ["/info/version", "/servers", "/paths/~1a", "/info/title", "/x-typo"];
    const report = await compare(published, undefined, ignore);
    assert.deepEqual([report.same, report.places.count, report.ignored, report.result.changes], [true, 0, [{ pointer: "/info/version", differs: true }, { pointer: "/servers", differs: true }, { pointer: "/paths/~1a", differs: true }, { pointer: "/info/title", differs: false }, { pointer: "/x-typo" }], []]);
    assert.match(driftText(report), /\n\n  Left out:\n    \/info\/version  \(differs\)\n[^]*    \/info\/title  \(the same\)\n    \/x-typo  \(in neither of them\)\n\n✔/);
    // With something else that differs, its changes aren't there either
    const other = await compare({ ...published, paths: { ...published.paths, "/b": published.paths["/a"] } }, undefined, ignore);
    assert.deepEqual([other.same, other.places.first, other.result.changes.map((c) => c.message), other.result.summary], [false, ["/paths/~1b"], ["GET /b was added"], { breaking: 0, risky: 0, safe: 1, acknowledged: 0, failing: 0 }]);
  });

  it("is only what the pointer names", async () => {
    const { info, ...rest } = api();
    const published = { ...rest, info: { ...info, version: "2", "version-b": "1" } };
    assert.deepEqual((await compare(published, undefined, ["/info/version"])).places.first, ["/info/version-b"]);
    assert.deepEqual((await compare(published, undefined, ["/info/version/x", "/info/v"])).places.count, 2);
  });

  it("still counts where something else leads to it", async () => {
    const X = (type: string) => ({ type: "object", properties: { n: { type } } });
    const split = { "a.json": api({ $ref: "x.json" }, { "x-a": { $ref: "x.json" } }), "x.json": X("string") };
    const published = api({ $ref: "#/components/schemas/X" }, { "x-a": { $ref: "#/components/schemas/X" }, components: { schemas: { X: X("integer") } } });
    for (const ignore of ["/x-a", "/paths/~1a"]) assert.deepEqual(await compare(published, split, [ignore]).then((x) => [x.same, x.places.first]), [false, ["/components/schemas/X/properties/n/type"]], ignore);
    // Then nothing leads to X any more
    assert.deepEqual(await compare(published, split, ["/x-a", "/paths/~1a"]).then((x) => [x.places.first, x.ignored.map((i) => i.differs)]), [["/components/schemas/X"], [true, true]]);
    // Two places that are one in YAML
    const yaml = `openapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths: {}\nx-a: &x { n: { type: integer } }\nx-b: *x\n`;
    const { paths: _, ...rest } = api(undefined, { "x-a": { $ref: "x.json" }, "x-b": { $ref: "x.json" } });
    assert.deepEqual((await compare(yaml, { "a.json": { ...rest, paths: {} }, "x.json": { n: { type: "string" } } }, ["/x-a"])).places.first, ["/x-b/n/type"]);
  });

  it("changes nothing that follows from it", async () => {
    const { info, ...rest } = api();
    const title = { info: { ...info, title: "B" } };
    const key = { components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "K" } } } };
    // Each is reported somewhere else: at the operations, and at the whole description
    const secured = await compare({ ...rest, ...title, ...key, security: [{ key: [] }] }, { "a.json": { ...api(), ...key } }, ["/security"]);
    assert.deepEqual([secured.places.first, secured.result.changes, secured.result.summary.breaking], [["/info/title"], [], 0]);
    const servers = (url: string) => ({ servers: [{ url }] });
    const moved = await compare({ ...rest, ...title, ...servers("https://b.example.com") }, { "a.json": api(undefined, servers("https://a.example.com")) }, ["/servers"]);
    assert.deepEqual([moved.places.first, moved.result.changes], [["/info/title"], []]);
  });

  it("can be inside of something that only one has, or in something else that is left out", async () => {
    const { info, ...rest } = api(undefined, { "x-build": { sha: "a" } });
    const report = await compare({ ...rest, info: { ...info, version: "2" } }, undefined, ["/x-build/sha", "/info", "/info/version", "/info/title"]);
    assert.deepEqual([report.places.first, report.ignored.map((i) => i.differs)], [["/x-build"], [true, true, true, false]]);
  });

  it("isn't followed", async () => {
    const docs = { "x-docs": { $ref: "docs.json" } };
    const split = { "a.json": api({ $ref: "x.json" }, docs), "x.json": { type: "string" }, "docs.json": {} };
    await assert.rejects(compare(api(undefined, docs), split), problem(/docs\.json, which isn't fetched/));
    assert.deepEqual(await compare(api(undefined, docs), split, ["/x-docs"]).then((x) => [x.same, x.ignored]), [true, [{ pointer: "/x-docs", differs: true }]]);
  });

  it("changes nothing that it doesn't name", async () => {
    // Without the docs, only one file is left
    const components = { schemas: { X: { type: "string" } } };
    const reviewed = { "a.json": api({ $ref: "#/components/schemas/X" }, { components, "x-docs": { $ref: "docs.json" } }), "docs.json": {} };
    assert.equal((await compare(api(components.schemas.X, { components }), reviewed, ["/x-docs"])).same, true);
  });

  it("can't be what a reference leads to", async () => {
    const place = "/paths/~1a/get/responses/200/content/application~1json/schema";
    const doc = (type: string, $ref: string) => {
      const { paths, ...rest } = api({ type }, { "x-own": { a: { $ref: "#/x-own/b" }, b: 1 } });
      return { ...rest, paths: { ...paths, "/b": api({ $ref }).paths["/a"] } };
    };
    for (const $ref of [`#${place}`, `a.json#${place}`]) await assert.rejects(compare(doc("integer", $ref), { "a.json": doc("string", $ref) }, ["/paths/~1a"]), problem(/can't leave out \/paths\/~1a, because ".*" refers to it/), $ref);
    // Only from another file
    const split = { "a.json": api({ $ref: "x.json" }, { "x-t": { type: "string" } }), "x.json": { $ref: "a.json#/x-t" } };
    await assert.rejects(compare(api({ type: "string" }, { "x-t": { type: "string" } }), split, ["/x-t"]), problem(/refers to it/));
    // From inside of it, or to its neighbour
    assert.equal((await compare(doc("string", "#/x-own/b"), { "a.json": { ...doc("string", "#/x-own/b"), "x-c": 1 } }, ["/x-c", "/paths/~1a"])).same, true);
    const { "x-own": _, ...without } = doc("string", "b.json") as Record<string, unknown>;
    assert.equal((await compare(without, { "a.json": doc("string", "b.json") }, ["/x-own"])).same, true);
  });

  it("can be broken itself", async () => {
    const host = new MemoryHost({ "mem:///a.json": JSON.stringify(api(undefined, { "x-docs": { $ref: "docs.json" } })), "mem:///docs.json": "{" });
    const drift = (ignore: string[]) => compareWithPublished({ id: "a", entry: "mem:///a.json" }, { url: URL_, text: JSON.stringify(api()), digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///", ignore });
    await assert.rejects(drift([]), problem(/^a can't be read completely/));
    assert.equal((await drift(["/x-docs"])).same, true);
  });

  it("can't be what others depend on, or only a part of what a reference or a list has", async () => {
    const reviewed = { "a.json": { ...api(), info: { $ref: "info.json" }, servers: [{ url: "/" }] }, "info.json": {} };
    for (const [pointer, about] of [["/openapi", /depend on \/openapi/], ["/$self", /depend on/], ["/jsonSchemaDialect", /depend on/], ["/components/schemas/X", /depend on \/components/], ["/info/version", /\/info has a \$ref; leave that out as a whole/], ["/servers/0/url", /\/servers is a list/]] as const) await assert.rejects(compare(api(), reviewed, [pointer]), problem(about), pointer);
    assert.equal((await compare(api(), reviewed, ["/info", "/servers"])).same, true);
    const yaml = 'openapi: 3.1.0\nx-b: &b { version: "0" }\ninfo: { <<: *b, title: A }\npaths: {}\n';
    await assert.rejects(compare(yaml, undefined, ["/info/version"]), problem(/\/info takes fields from another place with <</));
    const graphql = compareWithPublished({ id: "a", entry: "mem:///a.graphql" }, { url: URL_, text: "type Query { a: Int }", digest: "" }, [graphqlPack], new MemoryHost({ "mem:///a.graphql": "type Query { b: Int }" }), { today: "2026-01-01", root: "mem:///", ignore: ["/types/Query"] });
    await assert.rejects(graphql, problem(/only for OpenAPI/));
  });
});

describe("fetching what is published", () => {
  it("only takes addresses that are safe to ask", async () => {
    for (const [address, about] of [["openapi.yaml", /must start with/], ["file:///etc/hosts", /must start with/], ["http://api.example.com/a", /isn't encrypted/], ["http://localhost.example.com/a", /isn't encrypted/], ["http://127.0.0.1.example.com/a", /isn't encrypted/]] as const) await assert.rejects(fetchPublished(address), problem(about), address);
    await assert.rejects(fetchPublished("https://me:hidden@api.example.com/a"), (err: Error) => problem(/user name or password/)(err) && !err.message.includes("hidden"));
  });

  it("says what is wrong, without the query", async () => {
    let asked = 0;
    await serving((req, res) => {
      asked++;
      if (req.url!.startsWith("/moved")) res.writeHead(302, { location: "/ok" }).end();
      else if (req.url!.startsWith("/large")) res.end("x".repeat(3 * 1024 * 1024));
      else if (req.url!.startsWith("/latin")) res.end(Buffer.from([0x61, 0xe9, 0x61]));
      else if (req.url!.startsWith("/cut")) res.writeHead(200, { "content-length": "100" }).write("{", () => res.destroy());
      else if (req.url!.startsWith("/slow")) res.write("{");
      else res.writeHead(404).end();
    }, async (url) => {
      for (const [path, about] of [["moved", /answered 302, a redirect/], ["large", /larger than 1 MB/], ["latin", /isn't UTF-8/], ["cut", /can't be reached/], ["gone", /answered 404/]] as const)
        await assert.rejects(fetchPublished(`${url}/${path}?token=hidden`, { mostBytes: 1024 * 1024 }), (err: Error) => problem(about)(err) && !err.message.includes("hidden"), path);
      assert.equal(asked, 5);
      await assert.rejects(fetchPublished(`${url}/slow`, { timeoutMs: 200 }), problem(/within 0.2 seconds/));
    });
    await assert.rejects(fetchPublished("http://127.0.0.1:1/a"), problem(/can't be reached/));
  });

  it("sends the headers that it is given, instead of its own", async () => {
    let got: unknown;
    await serving((req, res) => ((got = [req.headers.accept, req.headers.authorization]), res.end("abc")), async (url) => {
      const { digest, text, url: shown } = await fetchPublished(`${url}/a?token=hidden#x`, { headers: { Accept: "text/plain", Authorization: "Bearer t" } });
      assert.deepEqual([got, text, shown, digest], [["text/plain", "Bearer t"], "abc", `${url}/a`, "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]);
    });
  });
});

describe("apiward drift", () => {
  writeFileSync(join(dir, "a.json"), JSON.stringify(api()));
  writeFileSync(join(dir, ".apiward.yaml"), "apis:\n  shop: { entry: a.json }\n");

  it("tells same, different and unknown apart", async () => {
    await serving((req, res) => {
      if (req.headers.authorization !== "Bearer t") res.writeHead(401).end();
      else res.end(JSON.stringify(req.url === "/new" ? api({ type: "integer" }) : api()));
    }, async (url) => {
      const auth = ["--header", "Authorization=PORTAL_AUTH"];
      const env = { PORTAL_AUTH: "Bearer t" };
      const [same, named, differs, refused] = await Promise.all([run([`${url}/a`, "a.json", ...auth], env), run([`${url}/a`, "--api", "shop", ...auth, "--output", "out.txt"], env), run([`${url}/new`, "a.json", "--format", "json", "--ignore", "#/info/version", ...auth], env), run([`${url}/a`, "a.json"])]);
      assert.deepEqual([same.status, named.status, differs.status, refused.status], [0, 0, 1, 3], same.err + named.err + differs.err);
      assert.match(readFileSync(join(dir, "out.txt"), "utf8"), /^shop and [^]*✔/);
      const report = JSON.parse(differs.out) as Record<string, unknown>;
      assert.deepEqual([report["version"], report["same"], report["url"]], [1, false, `${url}/new`]);
      assert.deepEqual(report["ignored"], [{ pointer: "/info/version", differs: false }]);
      assert.deepEqual([refused.out, refused.err], ["", `apiward: ${url}/a answered 401\n`]);
    });
  });

  it("refuses wrong options, without repeating a secret", async () => {
    const url = "https://api.example.com/a";
    const wrong = await Promise.all([[], [url, "a.json", "b.json"], [url, "a.json", "--api", "shop"], [url, "a.json", "--header", "Authorization: hidden"], [url, "a.json", "--header", "X-Api-Key=hidden_abc123"], [url, "a.json", "--header", "Authorization=BROKEN"], [url, "a.json", "--header", "Host=PATH"], [url, "a.json", "--ignore", "info"], [url, "a.json", "--ignore", "/"], [url, "a.json", "--ignore", "#"], [url, "a.json", "--format", "sarif"]].map((args) => run(args, { BROKEN: "hidden\nx" })));
    for (const { status, out, err } of wrong) assert.deepEqual([status, out, err.includes("hidden"), err.includes("internal")], [3, "", false, false], err);
  });
});
