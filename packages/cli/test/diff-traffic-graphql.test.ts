/** `diff --traffic` for GraphQL: what the queries of recorded requests use of the old schema. */
import assert from "node:assert/strict";
import { it } from "node:test";
import type { Change } from "@apiward/engine";
import { folder } from "./folder.ts";

const { run, write } = folder();

const SCHEMA = `
directive @cached(seconds: Int) on FIELD
interface Node { id: ID!, tag: String }
type Book implements Node { id: ID!, tag: String, title(upper: Boolean): String, color: Color, price: Int }
type Film implements Node { id: ID!, tag: String }
union Found = Book | Film
enum Color { RED GREEN }
enum Sort { NAME DATE }
input Filter { text: String, sort: Sort, old: Int }
type Query { books(first: Int, filter: Filter): [Book], node(id: ID!): Node, search: [Found] }
type Mutation { add(title: String): Book }
`;
interface Ask { readonly query?: string; readonly variables?: object; readonly extensions?: object }
const lines = (...asks: Ask[]) => asks.map((body) => JSON.stringify({ request: { method: "POST", url: "/graphql", headers: { "content-type": "application/json" }, body }, response: { status: 200, headers: { "content-type": "application/json" }, body: { data: {} } } })).join("\n");

function observed(change: (schema: string) => string, ...asks: Ask[]) {
  const now = change(SCHEMA);
  assert.notEqual(now, SCHEMA);
  const r = run("diff", write("old.graphql", SCHEMA), write("new.graphql", now), "--traffic", write("t.jsonl", lines(...asks)), "--format", "json");
  assert.notEqual(r.status, 3, r.err);
  const { changes } = (JSON.parse(r.out) as { apis: { result: { changes: Change[] } }[] }).apis[0]!.result;
  return Object.fromEntries(changes.map(({ subject, observed: o }) => [subject, o === undefined ? undefined : [o.status, o.count, o.of, ...(o.around ? ["around"] : []), ...(o.missing ? ["missing"] : [])]]));
}
const without = (...parts: string[]) => (schema: string) => parts.reduce((s, part) => s.replace(part, ""), schema);

it("counts fields, arguments, input fields and enum values, by variables too", () => {
  const asks: Ask[] = [
    { query: "query A($f: Filter) { books(filter: $f) { ...b } } fragment b on Book { title(upper: true) }", variables: { f: { sort: "DATE" } } },
    { query: "{ books(first: 1, filter: { text: \"x\" }) { price } }" },
    { query: "query A($n: Int) { books(first: $n) { id } }" },
  ];
  assert.deepEqual(observed(without(", price: Int", "first: Int, ", ", old: Int", "text: String, ", " DATE", "(upper: Boolean)"), ...asks), {
    "Book.price": ["seen", 1, 3],
    "Query.books(first)": ["seen", 1, 3],
    "Filter.old": ["not-seen", 0, 2],
    "Filter.text": ["seen", 1, 2],
    "Sort.DATE": ["seen", 1, 1],
    "Book.title(upper)": ["seen", 1, 1],
  });
});

it("knows what is asked for through interfaces, unions and directives", () => {
  const asks: Ask[] = [{ query: "{ node(id: 1) { tag } }" }, { query: "{ search { ... on Film { id } } }" }, { query: "{ search { __typename @cached(seconds: 1) } }" }];
  assert.deepEqual(observed(without(", tag: String", ", tag: String", ", tag: String"), ...asks), { "Node.tag": ["seen", 1, 3], "Book.tag": ["seen", 1, 3], "Film.tag": ["seen", 1, 3] });
  assert.deepEqual(observed(without(" | Film"), ...asks), { "Found|Film": ["seen", 1, 3] });
  assert.deepEqual(observed((s) => s.replace("(seconds: Int)", ""), ...asks), { "@cached(seconds)": ["seen", 1, 1] });
});

it("says who doesn't have what became required, and who gets what is new", () => {
  const asks: Ask[] = [{ query: "{ books(first: 1) { color } }" }, { query: "{ books { id } }" }, { query: "query A($n: Int) { books(first: $n) { id } }" }, { query: "{ search { __typename } }" }];
  assert.deepEqual(observed((s) => s.replace("first: Int", "first: Int!"), ...asks), { "Query.books(first)": ["seen", 2, 3, "missing"] });
  assert.deepEqual(observed((s) => s.replace("first: Int", "first: Int, last: Int!"), ...asks), { "Query.books(last)": ["seen", 3, 4, "around"] });
  assert.deepEqual(observed((s) => s.replace("RED GREEN", "RED GREEN BLUE"), ...asks), { "Color.BLUE": ["seen", 1, 4, "around"] });
  assert.deepEqual(observed((s) => s.replace("Book | Film", "Book | Film | Extra") + "type Extra { a: Int }", ...asks), { "Found|Extra": ["seen", 1, 4, "around"], Extra: undefined });
  assert.deepEqual(observed(without("(title: String)"), ...asks), { "Mutation.add(title)": ["unobserved", 0, undefined] });
});

it("doesn't say that something isn't used if it couldn't read all requests", () => {
  const asks: Ask[] = [{ query: "{ books { id } }" }, { extensions: { persistedQuery: { version: 1, sha256Hash: "a".repeat(64) } } }];
  assert.deepEqual(observed(without(", price: Int"), ...asks), { "Book.price": ["unknown", 0, undefined] });
  assert.match(run("diff", "old.graphql", "new.graphql", "--traffic", "t.jsonl").out, /recorded: {2}unknown: 1 of its 2 requests can't be read, such as those with only the ID of a query\n/);
  assert.deepEqual(observed(without("id: ID!, tag: String, "), ...asks)["Book.id"], ["seen", 1, 1]);
});
