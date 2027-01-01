import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodePointer, MemoryHost, positionAt } from "@apiward/engine";
import { definitionAt, linkAt, linksOf, nameOf, openapiPack, usesOf } from "../src/index.ts";

const MAIN = `openapi: 3.1.0
info: { title: A, version: "1" }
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
      return target && usesOf(links, target).map((l) => `${l.doc.uri.slice(7)}#${encodePointer(l.pointer)}`).sort();
    };
    const cat = ["main.yaml#/components/schemas/Cat/properties/friend/$dynamicRef", "main.yaml#/components/schemas/Pet/discriminator/mapping/cat", "main.yaml#/components/schemas/Pet/oneOf/0/$ref", "shared.yaml#/Body/content/application~1json/schema/$ref"];
    assert.deepEqual(uses("    Cat:\n".trimStart()), cat);
    assert.deepEqual(uses("friend:"), cat, "the definition around the place");
    assert.deepEqual(uses("#/components/schemas/Cat"), cat, "from a reference");
    assert.deepEqual(uses("Pet:\n"), ["main.yaml#/paths/~1pets/get/responses/200/content/application~1json/schema/$ref"], "what an example has is data");
    assert.equal(uses("title: A"), undefined);
  });
});
