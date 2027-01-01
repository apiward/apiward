import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { definitionAt, linkAt, MemoryHost, nameOf, pointerOf, positionAt, usesOf, type Target } from "@apiward/engine";
import { graphqlPack } from "../src/index.ts";

const A = `"Marks what is old"
directive @old(by: Role) on OBJECT | FIELD_DEFINITION
schema { query: Root }
type Root {
  pets(role: Role = ADMIN): [ # all
    Pet!]! @old
  count: Int @deprecated
  lost: Gone
}
interface Node { id: ID! }
directive @late on OBJECT
"""
A pet
"""
type Pet implements Node @old { id: ID!, friend: Pet }
type Cat { id: ID! }
union Any = Pet | Cat
enum Role { ADMIN }
input Filter { role: [Role!] }
`;
const B = `extend type Pet @late { any: Any }
extend type Remote @old { pet: Pet }
type Shop { remote: Remote }
`;
const files = { "mem:///a.graphql": A, "mem:///b.graphql": B };
const graph = await graphqlPack.assembleFiles!(Object.keys(files), new MemoryHost(files));
const links = graphqlPack.links!(graph, undefined);
const place = ({ doc, ...target }: Target) => {
  const { start, end } = nameOf({ doc, ...target });
  return `${doc.uri.slice(-9, -8)}${positionAt(doc, start).line} ${doc.text.slice(start, end)}`;
};
/** At the first place with this text, or `skip` characters after its start. */
const at = (file: "a" | "b", text: string, skip = 0) => {
  const index = files[`mem:///${file}.graphql`].indexOf(text);
  assert.notEqual(index, -1, text);
  return [`mem:///${file}.graphql`, index + skip] as const;
};
const to = (...where: Parameters<typeof at>) => {
  const link = linkAt(links, ...at(...where));
  return link?.to === undefined ? link?.problem : place(link.to);
};
const uses = (...where: Parameters<typeof at>) => {
  const target = definitionAt(links, ...at(...where));
  return target && usesOf(links, target).map(({ doc, text }) => `${doc.uri.slice(-9, -8)}${positionAt(doc, text.start).line} ${doc.text.slice(text.start, text.end)}`).sort();
};

describe("the names of types in a schema, for editors", () => {
  it("lead to their definition, in another file too", () => {
    const pet = `a${A.split("\n").findIndex((l) => l.startsWith("type Pet")) + 1} Pet`;
    assert.equal(to("a", "Pet!]!", 1), pet);
    assert.equal(to("a", "friend: Pet", 9), pet);
    assert.equal(to("a", "= Pet |", 3), pet);
    assert.equal(to("b", "type Pet", 6), pet);
    assert.equal(to("b", "pet: Pet", 6), pet);
    assert.equal(to("a", "query: Root", 8), "a4 Root");
    assert.equal(to("a", "implements Node", 12), "a10 Node");
    assert.equal(to("a", "role: Role", 7), "a18 Role");
    assert.equal(to("a", "[Role!]", 2), "a18 Role");
    assert.equal(to("a", "by: Role", 5), "a18 Role");
    assert.match(to("a", "]! @old", 4) ?? "", /^a2 @?old$/);
    assert.match(to("b", "@late", 2) ?? "", /^a11 @?late$/);
  });

  it("say why there is nowhere to go", () => {
    assert.equal(to("a", "count: Int", 8), '"Int" is a part of GraphQL itself');
    assert.equal(to("a", "@deprecated", 2), '"deprecated" is a part of GraphQL itself');
    assert.equal(to("a", "lost: Gone", 7), '"Gone" isn\'t defined in the files of this API');
    for (const no of ["lost", "count", "ADMIN)", "# all"]) assert.equal(to("a", no, 1), undefined, no);
  });

  it("lead to the first extension of a type that is defined elsewhere", () => {
    assert.equal(to("b", "remote: Remote", 9), "b2 Remote");
    assert.deepEqual(uses("b", "Remote", 1), ["b2 Remote", "b3 Remote"]);
  });

  it("are found from the definition, wherever the cursor is in it", () => {
    const pets = ["a15 Pet", "a17 Pet", "a6 Pet", "b1 Pet", "b2 Pet"];
    for (const [text, skip] of [["type Pet", 6], ["type Pet", 1], ["A pet", 1], ["friend", 1], ["friend: Pet", 9]] as const) assert.deepEqual(uses("a", text, skip), pets, text);
    // Definitions of types and directives take turns in the file
    assert.deepEqual(uses("a", "directive @late", 12), ["b1 late"]);
    assert.deepEqual(uses("a", "directive @old", 12), ["a15 old", "a6 old", "b2 old"]);
    assert.deepEqual(uses("a", "enum Role", 6), ["a19 Role", "a2 Role", "a5 Role"]);
    assert.equal(uses("a", "schema {", 2), undefined);
  });

  it("know where they are", () => {
    assert.deepEqual(pointerOf(linkAt(links, ...at("a", "friend: Pet", 9))!), ["types", "Pet", "fields", "friend", "type"]);
  });
});
