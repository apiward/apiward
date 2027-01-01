/** `diff --traffic` for GraphQL: what the queries of recorded requests use of the old schema. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { it } from "node:test";
import type { Change } from "@apiward/engine";
import { folder } from "./folder.ts";

const { dir, run, write } = folder();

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
    "Query.books(first)": ["seen", 2, 3],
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

it("counts who leaves something out or sends null, in each place", () => {
  const more = (to: string) => (s: string) => s.replace("first: Int", to);
  const query = "query A($n: Int) { books(first: $n) { id } }";
  const asks: Ask[] = [{ query, variables: { n: 1 } }, { query, variables: { n: null } }, { query }, { query: "{ a: books(first: 1) { id } b: books { id } }" }, { query: "query A($n: Int = 3) { books(first: $n) { id } }" }];
  assert.deepEqual(observed(more("first: Int!"), ...asks), { "Query.books(first)": ["seen", 4, 5, "missing"] });
  write("new.graphql", more("first: Int! = 10")(SCHEMA));
  const both = JSON.parse(run("diff", "old.graphql", "new.graphql", "--traffic", "t.jsonl", "--format", "json").out).apis[0].result.changes as Change[];
  assert.deepEqual(Object.fromEntries(both.map((c) => [c.kind, c.observed?.count])), { "reference-narrowed": 1, "default-value-changed": 2 }, "the new default is for those who leave it out");
  assert.deepEqual(observed(more("first: Int = 10"), ...asks), { "Query.books(first)": ["seen", 2, 5, "missing"] });
  assert.deepEqual(observed(more("first: String!"), ...asks), { "Query.books(first)": ["seen", 5, 5, "around"] });
  const sorts: Ask[] = [{ query: "query A($s: Sort) { books(filter: { sort: $s }) { id } }" }, { query: "query A($f: Filter) { books(filter: $f) { id } }", variables: { f: { sort: null } } }, { query: "{ books(filter: { sort: NAME }) { id } }" }];
  assert.deepEqual(observed((s) => s.replace("sort: Sort", "sort: Sort!"), ...sorts), { "Filter.sort": ["seen", 2, 3, "missing"] });
  const r = run("diff", write("old.graphql", SCHEMA.replace("first: Int", "first: Int! = 10")), write("new.graphql", SCHEMA.replace("first: Int", "first: Int!")), "--traffic", write("t.jsonl", lines({ query: "{ books { id } }" })));
  assert.match(r.out, /recorded: {2}missing in 1 of 1 request\n/);
});

it("finds enums in answers, and directives everywhere in a query", () => {
  assert.deepEqual(observed(without("enum Color { RED GREEN }", ", color: Color"), { query: "{ books { color } }" })["Color"], ["seen", 1, 1]);
  const on = (s: string) => s.replace("on FIELD", "on FIELD | QUERY | FRAGMENT_DEFINITION | VARIABLE_DEFINITION");
  for (const query of ["query A @cached { books { id } }", "query A($n: Int @cached) { books(first: $n) { id } }", "{ books { ...b } } fragment b on Book @cached { id }"]) {
    const r = run("diff", write("old.graphql", on(SCHEMA)), write("new.graphql", SCHEMA.replace(/directive.*/, "")), "--traffic", write("t.jsonl", lines({ query })));
    assert.match(r.out, /@cached was removed.*\n(?: +instead.*\n)? +recorded: {2}seen in 1 of 1 request\n/, query);
  }
});

it("looks into each spread, defaults of variables, and arguments of directives", () => {
  for (const order of ["node(id: 1) { ...f } search { ...f }", "search { ...f } node(id: 1) { ...f }"]) assert.deepEqual(observed(without(" | Film"), { query: `{ ${order} } fragment f on Film { id }` }), { "Found|Film": ["seen", 1, 1] }, order);
  assert.deepEqual(observed(without(" DATE"), { query: "query A($s: Sort = DATE) { books(filter: { sort: $s }) { id } }", variables: { s: "NAME" } }), { "Sort.DATE": ["seen", 1, 1] });
  const old = `${SCHEMA}directive @order(by: Sort, or: Filter) on FIELD\n`;
  for (const args of ["by: DATE", "or: { sort: DATE }"]) {
    const r = run("diff", write("old.graphql", old), write("new.graphql", old.replace(" DATE", "")), "--traffic", write("t.jsonl", lines({ query: `{ books @order(${args}) { id } }` })));
    assert.match(r.out, /Sort\.DATE was removed.*\n(?: +instead.*\n)? +recorded: {2}seen in 1 of 1 request\n/, args);
  }
});

it("knows that recordings don't have subscriptions", () => {
  const old = `${SCHEMA}type Subscription { added(of: String): Book, gone: Book }\n`;
  const r = run("diff", write("old.graphql", old), write("new.graphql", old.replace(", gone: Book", "")), "--traffic", write("t.jsonl", lines({ query: "{ books { id } }" })));
  assert.match(r.out, /recorded: {2}unknown: recordings rarely have subscriptions/);
});

it("needs no answers, and no requests that it can read", () => {
  write("old.graphql", SCHEMA);
  write("new.graphql", SCHEMA.replace(", price: Int", ""));
  const bare = (body: object) => JSON.stringify({ request: { method: "POST", url: "/graphql", headers: { "content-type": "application/json" }, body }, response: { status: 200, headers: { "content-type": "application/json" } } });
  const seen = run("diff", "old.graphql", "new.graphql", "--traffic", write("t.jsonl", bare({ query: "{ books { price } }" })));
  assert.deepEqual([seen.status, /recorded: {2}seen in 1 of 1 request\n/.test(seen.out)], [2, true], seen.all);
  const ids = run("diff", "old.graphql", "new.graphql", "--traffic", write("t.jsonl", lines({ extensions: { persistedQuery: { version: 1, sha256Hash: "a".repeat(64) } } })));
  assert.deepEqual([ids.status, /recorded: {2}unknown: 1 of its 1 requests can't be read/.test(ids.out)], [2, true], ids.all);
});

it("says that it can't tell when two APIs have one address", () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "ignore" });
  for (const name of ["one", "two"]) write(`${name}.graphql`, SCHEMA);
  write(".apiward.yaml", "extends: []\napis:\n  one: { entry: one.graphql }\n  two: { entry: two.graphql }\n");
  git("init", "-q");
  git("add", ".apiward.yaml", "one.graphql", "two.graphql");
  git("commit", "-qm", "a");
  write("one.graphql", SCHEMA.replace(", price: Int", ""));
  write("t.jsonl", lines({ query: "{ books { price } }" }));
  const r = run("diff", "--base", "HEAD", "--traffic", "t.jsonl");
  assert.equal(r.status, 2, r.all);
  assert.match(r.out, /recorded: {2}unknown: another API has the same address/);
  assert.doesNotMatch(r.out, /no request was for it/);
});
