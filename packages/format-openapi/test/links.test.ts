import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { at, encodePointer, get, getEntry, MemoryHost, positionAt, type Node } from "@apiward/engine";
import { definitionAt, linkAt, linksOf, namedAt, nameOf, openapiPack, pointerOf, usesOf } from "../src/index.ts";

const MAIN = `openapi: 3.1.0
info: { title: A, version: "1" }
security: [{ key: [] }]
paths:
  /pets:
    get:
      operationId: list
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Pet" }
          links:
            next: { operationRef: "#/paths/~1pets/get" }
    post:
      requestBody: { $ref: "shared.yaml#/Body" }
      responses: {}
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: K }
  schemas:
    Pet:
      oneOf: [{ $ref: "#/components/schemas/Cat" }]
      discriminator:
        propertyName: kind
        mapping:
          cat: Cat
          gone: "#/components/schemas/Gone"
    Cat:
      $dynamicAnchor: cat
      type: object
      properties:
        friend: { $dynamicRef: "#cat" }
      example: { $ref: "#/components/schemas/Pet" }
`;
const SHARED = `Body:
  content:
    application/json:
      schema: { $ref: "main.yaml#/components/schemas/Cat" }
Unused: { $ref: "#/Body" }
`;
const graph = await openapiPack.assemble("mem:///main.yaml", new MemoryHost({ "mem:///main.yaml": MAIN, "mem:///shared.yaml": SHARED }));
const links = linksOf(graph, "3.1.0");
const offset = (text: string, needle: string) => text.indexOf(needle) + 1;

describe("references for editors", () => {
  it("lead to what they name, whatever kind they are", () => {
    const to = (needle: string, text = MAIN, uri = "mem:///main.yaml") => {
      const link = linkAt(links, uri, offset(text, needle));
      return link && (link.to === undefined ? "nowhere" : `${link.to.doc.uri.slice(7)}#${encodePointer(link.to.pointer)}:${positionAt(link.to.doc, nameOf(link.to).start).line}`);
    };
    const line = (needle: string, text = MAIN) => text.slice(0, text.indexOf(needle)).split("\n").length;
    assert.equal(to("$ref: \"#/components/schemas/Pet\" }\n          links"), `main.yaml#/components/schemas/Pet:${line("    Pet:\n")}`);
    assert.equal(to("#/paths/~1pets/get"), `main.yaml#/paths/~1pets/get:${line("    get:\n")}`);
    assert.equal(to("shared.yaml#/Body"), "shared.yaml#/Body:1");
    assert.equal(to("Cat\n          gone"), `main.yaml#/components/schemas/Cat:${line("    Cat:\n")}`);
    assert.equal(to("#cat"), `main.yaml#/components/schemas/Cat:${line("    Cat:\n")}`);
    assert.equal(to("main.yaml#", SHARED, "mem:///shared.yaml"), `main.yaml#/components/schemas/Cat:${line("    Cat:\n")}`);
    assert.equal(to("#/components/schemas/Gone"), "nowhere");
    assert.equal(to("title: A"), undefined);
  });

  it("are found from the definition, and from another reference to it", () => {
    const uses = (needle: string) => {
      const target = definitionAt(links, "mem:///main.yaml", offset(MAIN, needle));
      return target && usesOf(links, target).map((l) => `${l.doc.uri.slice(7)}#${encodePointer(pointerOf(l))}`).sort();
    };
    const cat = ["main.yaml#/components/schemas/Cat/properties/friend/$dynamicRef", "main.yaml#/components/schemas/Pet/discriminator/mapping/cat", "main.yaml#/components/schemas/Pet/oneOf/0/$ref", "shared.yaml#/Body/content/application~1json/schema/$ref"];
    assert.deepEqual(uses("    Cat:\n".trimStart()), cat);
    assert.deepEqual(uses("friend:"), cat, "the definition around the place");
    assert.deepEqual(uses("#/components/schemas/Cat"), cat, "from a reference");
    assert.deepEqual(uses("Pet:\n"), ["main.yaml#/paths/~1pets/get/responses/200/content/application~1json/schema/$ref"], "what an example has is data");
    assert.equal(uses("title: A"), undefined);
    assert.deepEqual(uses("key: { type"), ["main.yaml#/security/0/key"], "a security scheme");
    const body = definitionAt(links, "mem:///shared.yaml", 1)!;
    assert.deepEqual(usesOf(links, body).map((l) => encodePointer(pointerOf(l))).sort(), ["/Unused/$ref", "/paths/~1pets/post/requestBody/$ref"], "also in what nothing uses");
  });

  it("are found in parts that nothing uses, by all their kinds and with any name", async () => {
    const files = {
      "mem:///main.yaml": `openapi: 3.2.0
info: { title: A, version: "1" }
paths:
  /a: { $ref: "paths/a.yaml" }
components:
  examples: { one: { $ref: "shared.yaml#/One" } }
`,
      "mem:///paths/a.yaml": `get:
  security: [{ "../shared.yaml#/Key": [] }]
  responses: { "200": { $ref: "../shared.yaml#/Ok" } }
`,
      "mem:///shared.yaml": `Ok: { description: OK }
Key: { type: mutualTLS }
One: { value: 1 }
Cat: &cat { type: object }
Alias: *cat
Any:
  discriminator: { propertyName: kind, mapping: { cat: "#/Cat" }, defaultMapping: "#/Cat" }
Parts:
  requestBodies:
    default: { content: { application/json: { schema: { $ref: "#/Cat" } } } }
  other: { $ref: "#/Alias" }
  links: { default: { operationRef: "#/Parts" } }
  example: { $ref: "#/Cat" }
`,
    };
    const all = linksOf(await openapiPack.assemble("mem:///main.yaml", new MemoryHost(files)), "3.2.0");
    const shared = files["mem:///shared.yaml"];
    const uses = (needle: string) => usesOf(all, definitionAt(all, "mem:///shared.yaml", shared.indexOf(needle) + 1)!).map((l) => encodePointer(pointerOf(l))).sort();
    assert.deepEqual(uses("Key:"), ["/get/security/0/..~1shared.yaml#~1Key"]);
    assert.deepEqual(uses("One:"), ["/components/examples/one/$ref"]);
    assert.deepEqual(uses("Parts:"), ["/Parts/links/default/operationRef"]);
    const cat = ["/Any/discriminator/defaultMapping", "/Any/discriminator/mapping/cat", "/Parts/other/$ref", "/Parts/requestBodies/default/content/application~1json/schema/$ref"];
    assert.deepEqual([uses("Cat:"), uses("Alias:")], [cat, cat], "an alias is the same definition");
  });

  it("are all that a $dynamicRef can lead to", async () => {
    const schemas = { Page: { $defs: { item: { $dynamicAnchor: "item" } }, items: { $dynamicRef: "#item" } }, Pets: { $ref: "#/components/schemas/Page", $defs: { own: { $dynamicAnchor: "item", type: "object" } } } };
    const text = JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: {}, components: { schemas } });
    const api = linksOf(await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": text })), "3.1.0");
    for (const name of ['"item":{', '"own":{']) assert.deepEqual(usesOf(api, definitionAt(api, "mem:///a.json", text.indexOf(name) + 2)!).map((l) => encodePointer(pointerOf(l))), ["/components/schemas/Page/items/$dynamicRef"], name);
  });
});

describe("the name at a place", () => {
  const read = async (text: string) => {
    const graph = await openapiPack.assemble("mem:///a.yaml", new MemoryHost({ "mem:///a.yaml": text }));
    return { graph, root: graph.entry?.root as Node, names: openapiPack.names?.(graph, openapiPack.version(graph) ?? "").names ?? [] };
  };
  const THREE = `openapi: 3.1.0
info: { title: A, version: "1" }
paths:
  /a/{id}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: string } }
    get:
      parameters:
        - $ref: "#/components/parameters/page"
        - { in: header, name: X-Tenant, schema: { type: string } }
        - { in: header, name: Authorization, schema: { type: string } }
        - { in: cookie, name: session, schema: { type: string } }
      responses:
        "200":
          description: OK
          headers: { X-Rate: { schema: { type: integer } }, Content-Type: { schema: { type: string } } }
          content: { application/json: { schema: { type: array, items: { properties: { inside: { type: object, properties: { deep: {} } } } } } } }
components:
  parameters:
    page: { name: pageSize, in: query, schema: { type: integer } }
  headers:
    Shared: { schema: { type: string } }
  securitySchemes:
    key: { type: apiKey, in: header, name: X-Key }
  schemas:
    properties:
      properties:
        properties: { type: object, properties: { name: { type: string }, example: { type: string }, in: { type: string } } }
        headers: { type: object }
      example: { properties: { wrong: 1 } }
      x-more: { properties: { wrong: 1 } }
`;
  const TWO = `swagger: "2.0"
info: { title: A, version: "1" }
paths:
  /a:
    post:
      parameters:
        - { name: file, in: formData, type: file }
        - { name: body, in: body, schema: { $ref: "#/definitions/A" } }
      responses: { 200: { description: OK, headers: { X-Rate: { type: integer } } } }
definitions:
  A: { type: object, properties: { a: { type: string } } }
securityDefinitions:
  key: { type: apiKey, in: query, name: token }
`;

  it("knows a file with reusable headers from one with an answer", () => {
    const at = (text: string) => namedAt(openapiPack.parse(text, "mem:///part.yaml").doc?.root as Node, text.indexOf("tenant"))?.in;
    assert.equal(at("headers: { tenant: { schema: {} } }\n"), undefined);
    assert.equal(at("description: OK\nheaders: { tenant: { schema: {} } }\n"), "header");
  });

  for (const [version, text] of [["3.1", THREE], ["2.0", TWO]] as const) {
    it(`is the same as the check has, and there are no others (${version})`, async () => {
      const { root, names } = await read(text);
      const wanted = names.flatMap((n) => Array.from({ length: n.count }, (_, i) => {
        const { path } = n.place(i);
        const node = at(root, path);
        const range = typeof path.at(-1) === "number" || get(node, "in") !== undefined && get(node, "name") !== undefined ? get(node, "name")?.range : getEntry(at(root, path.slice(0, -1)), String(path.at(-1)))?.keyRange;
        return `${range?.start} ${n.in} ${n.name}`;
      })).sort();
      const found = new Set<string>();
      for (let i = 0; i <= text.length; i++) {
        const named = namedAt(root, i);
        if (named !== undefined) found.add(`${named.range.start} ${named.in} ${named.name}`);
      }
      assert.ok(wanted.length > 2);
      assert.deepEqual([...found].sort(), wanted);
    });
  }
});
