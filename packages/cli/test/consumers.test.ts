/** `consumers`: which client a change breaks. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { folder } from "./folder.ts";

const json = (schema: object) => ({ description: "x", content: { "application/json": { schema } } });
const book = (properties: object, required: string[]) => json({ type: "object", required, properties });
const api = (paths: object, more: object = {}) => ({ openapi: "3.1.0", info: { title: "A", version: "1" }, ...more, paths });
const text = { type: "string" };
const OLD = api(
  { "/books": { get: { responses: { 200: book({ title: text, price: { type: "number" } }, ["title", "price"]) } } }, "/old": { get: { responses: { 200: { description: "x" } } } } },
  { security: [{ key: [] }], components: { securitySchemes: { key: { type: "http", scheme: "bearer" } } } },
);
const uses = (properties: object) => api({ "/books": { get: { responses: { 200: book(properties, Object.keys(properties)) } } } });

function project(consumers: Record<string, unknown>, before: unknown = OLD, name = "api.json") {
  const at = folder({});
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: at.dir, stdio: "ignore" });
  const ending = name.slice(name.lastIndexOf("."));
  for (const [id, content] of Object.entries(consumers)) at.write(`${id}${ending}`, content);
  at.write(name, before);
  at.write(".apiward.yaml", `extends: []\napis: { shop: { ${ending === ".json" ? `entry: ${name}` : `files: [${name}]`}, consumers: { ${Object.keys(consumers).map((id) => `${id}: ${id}${ending}`).join(", ")} } } }\n`);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "a");
  return { ...at, change: (now: unknown) => at.write(name, now), diff: (...args: string[]) => at.run("diff", "--base", "HEAD", ...args) };
}

const changed = structuredClone(OLD) as any;
changed.paths["/books"].get.responses[200] = book({ title: text, price: text }, ["title", "price"]);
delete changed.paths["/old"];

describe("clients of an API", () => {
  it("are told apart by what they use", () => {
    const p = project({ billing: uses({ title: text, price: { type: "number" } }), reader: uses({ title: text }) });
    const same = p.diff();
    assert.deepEqual([same.status, same.out.match(/✔ What it uses still fits/g)?.length], [0, 2], same.all);
    assert.doesNotMatch(same.out, /before either/, "what they left out is no expectation");
    p.change(changed);
    const { status, out } = p.diff();
    assert.equal(status, 2);
    const [, billing = "", reader = ""] = out.split(/^shop, as /m);
    assert.match(billing, /^billing uses it \(billing\.json\)\n {2}✖ breaking .*price.*type-changed {2}api\.json:\d+:\d+\n {2}to accept: change billing\.json once/);
    assert.match(reader, /^reader uses it \(reader\.json\)\n {2}✔ What it uses still fits\n/);
    assert.match(out, /✖ 2 breaking changes fail this check\n✖ What billing needs no longer fits\n$/, "the general result is as without clients");
    const apis = JSON.parse(p.diff("--format", "json").out).apis;
    assert.deepEqual(apis.map((a: any) => [a.api, a.consumer, a.file, a.result.summary.failing]), [["shop", undefined, undefined, 2], ["shop", "billing", "billing.json", 1], ["shop", "reader", "reader.json", 0]]);
    assert.match(p.diff("--format", "junit").out, /<testsuite name="shop, as billing uses it \(billing\.json\)"/);
    assert.match(p.diff("--format", "markdown").out, /^# shop, as billing uses it/m);
  });

  it("count although a waiver accepts the change, until their file changes", () => {
    const p = project({ billing: uses({ price: { type: "number" } }) });
    p.change(changed);
    p.write(".apiward/waivers.yaml", "- { change: type-changed, api: shop, subject: 'GET /books *', reason: Agreed }\n- { change: operation-removed, api: shop, subject: GET /old, reason: Agreed }\n");
    const { status, out } = p.diff();
    assert.equal(status, 2, out);
    assert.doesNotMatch(out, /fail this check/);
    assert.match(out, /✖ What billing needs no longer fits/);
    const attested = p.run("attest", "--base", "HEAD", "--output", "m.json");
    assert.notEqual(attested.status, 0);
    assert.match(attested.all, /shop, as billing uses it, has 1 breaking change/);
    p.write("billing.json", uses({ price: text }));
    assert.equal(p.diff().status, 0);
  });

  it("are only noted for what never fitted, and can't hide that their file is broken", () => {
    const p = project({ typo: uses({ titel: text }), gone: uses({}), wrong: "type Query { a: Int }", broken: "{" });
    p.write("gone.json", "");
    const { status, out } = p.diff();
    assert.equal(status, 3, out);
    assert.match(out, /shop, as typo uses it \(typo\.json\)\n {2}✔ What it uses still fits\n {2}1 of its expectations didn't hold before either: apiward diff typo\.json/);
    for (const id of ["gone", "wrong", "broken"]) assert.match(out, new RegExp(`✖ shop, as ${id} uses it \\(${id}\\.json\\): .*${id}\\.json`), id);
    assert.match(p.run("check").all, /No problems|✔/);
  });

  it("have expectations by place, whatever the API has instead", () => {
    const number = { price: { type: "number" } };
    const ref = (name: string) => json({ $ref: `#/components/schemas/${name}` });
    const shop = (names: Record<string, string>, price: string) => api(Object.fromEntries(Object.entries(names).map(([path, name]) => [path, { get: { responses: { 200: ref(name) } } }])), { components: { schemas: { Book: { type: "object", required: ["price"], properties: { price: { type: price } } }, Good: { type: "object", required: ["price"], properties: number } } } });
    const p = project({ billing: shop({ "/a": "Good", "/b": "Good", "/c": "Good" }, "number") }, shop({ "/a": "Book", "/b": "Book", "/c": "Good" }, "string"));
    p.change(shop({ "/a": "Book", "/b": "Book", "/c": "Book" }, "string"));
    const more = p.diff();
    assert.equal(more.status, 2);
    assert.match(more.out, /as billing uses it.*\n {2}✖ breaking Response property "price" of GET \/c changed type/);
    p.change(shop({ "/a": "Book", "/b": "Good", "/c": "Good" }, "string"));
    assert.match(p.diff().out, /as billing uses it.*\n {2}✔/, "one fewer");
    p.change(shop({ "/a": "Book", "/b": "Book", "/c": "Good" }, "boolean"));
    assert.match(p.diff().out, /as billing uses it.*\n {2}✔/, "it never was a number");
  });

  it("are compared although a file of the API was broken before, and not if one of their own is", () => {
    const now = { ...OLD, paths: { ...OLD.paths, "/other": { $ref: "./other.json" } } };
    const p = project({ billing: uses({ title: text }), lost: { ...OLD, paths: { "/books": { get: { responses: { 200: json({ $ref: "./gone.json" }) } } } } }, inside: { ...OLD, paths: { "/books": { get: { responses: { 200: json({ $ref: "#/components/schemas/Gone" }) } } } } } }, now);
    p.write("other.json", { get: { responses: { 200: { description: "x" } } } });
    const { status, out } = p.diff();
    assert.equal(status, 3, out);
    assert.match(out, /as billing uses it.*\n {2}✔/);
    assert.match(out, /✖ shop, as lost uses it \(lost\.json\): lost\.json can't be compared: .*gone\.json.* \(lost\.json:1\)/);
    assert.match(out, /✖ shop, as inside uses it \(inside\.json\): inside\.json can't be compared: .*Gone/);
  });

  it("have schemas for GraphQL", () => {
    const p = project({ app: "type Query { book: Book }\ntype Book { title: String }\n", old: "type Query { book: Book }\ntype Book { isbn: ID }\n" }, "type Query { book: Book }\ntype Book { title: String isbn: ID }\n", "api.graphql");
    p.change("type Query { book: Book }\ntype Book { title: String }\n");
    const { status, out } = p.diff();
    assert.equal(status, 2, out);
    assert.match(out, /as app uses it \(app\.graphql\)\n {2}✔/);
    assert.match(out, /✖ What old needs no longer fits/);
  });

  it("can list their queries for GraphQL", () => {
    const at = folder({});
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: at.dir, stdio: "ignore" });
    const schema = "type Query { books(first: Int, filter: Filter): [Book] }\ntype Book { title: String, price: Int, isbn: ID }\ninput Filter { text: String, old: Int }\n";
    at.write("api.graphql", schema);
    at.write("app/a.graphql", "query A($f: Filter) { books(filter: $f) { ...b } }\n");
    at.write("app/deep/b.graphql", "# Used in A\nfragment b on Book { title }\n");
    at.write("web.json", { format: "apollo-persisted-query-manifest", version: 1, operations: [{ id: "1", name: "B", type: "query", body: "query B { books(first: 1) { ...b } } fragment b on Book { price }" }] });
    at.write("relay.json", { abc: "query C($n: Int) { books(first: $n) { isbn cover } }" });
    const config = (app: string) => at.write(".apiward.yaml", `extends: []\napis: { shop: { files: [api.graphql], consumers: { app: "${app}", web: web.json, relay: relay.json } } }\n`);
    config("app/**/*.graphql");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "a");
    const result = (...parts: [string, string][]) => {
      at.write("api.graphql", parts.reduce((s, [a, b]) => s.replace(a, b), schema));
      const r = at.run("diff", "--base", "HEAD", "--format", "json");
      const { apis } = JSON.parse(r.out) as { apis: any[] };
      return Object.fromEntries(apis.filter((a) => a.consumer !== undefined).map((a) => [a.consumer, a.note ?? a.result.changes.map((c: any) => `${c.class} ${c.fails} ${c.subject}`)]));
    };
    assert.deepEqual(result([", price: Int", ""]), { app: [], web: ["breaking true Book.price"], relay: [] });
    assert.deepEqual(result(["title: String, ", ""]), { app: ["breaking true Book.title"], web: [], relay: [] });
    assert.deepEqual(result([", old: Int", ""]), { app: ["risky false Filter.old"], web: [], relay: [] });
    assert.match(at.run("diff", "--base", "HEAD").out, /Filter\.old was removed; its queries don't show whether it sends this/);
    assert.deepEqual(result(["first: Int", "first: Int!"]), { app: ["breaking true Query.books(first)"], web: [], relay: ["breaking true Query.books(first)"] });
    assert.match(at.run("diff", "--base", "HEAD").out, /as relay uses it \(relay\.json\)\n(?:.*\n)*? {2}Something in its queries didn't fit before either: Book has no field "cover" \(relay\.json\)/);
    // Each finding of the review: what a variable can send, types inside others, a field called "schema", brackets in a name
    const only = (before: string, after: string, query: string, name = "q.graphql") => {
      at.write("api.graphql", before);
      at.write(name, query);
      at.write(".apiward.yaml", `extends: []\napis: { shop: { files: [api.graphql], consumers: { q: "${name}" } } }\n`);
      git("add", "-A");
      git("commit", "-qm", "b");
      at.write("api.graphql", after);
      const r = at.run("diff", "--base", "HEAD", "--trace", "--format", "json");
      const q = (JSON.parse(r.out) as { apis: any[] }).apis.find((a) => a.consumer === "q");
      return q.note ?? q.result.changes.map((c: any) => `${c.class} ${c.subject}`);
    };
    const books = "type Query { books(first: Int = 10, filter: Filter): Int schema: Int }\ninput Filter { status: Status, n: Int = 1 }\nenum Status { A B }\n";
    const required = books.replace("first: Int =", "first: Int! =");
    for (const query of ["query A($n: Int) { books(first: $n) }", "query A($n: Int = 5) { books(first: $n) }"]) assert.deepEqual(only(books, required, query), ["risky Query.books(first)"], query);
    assert.deepEqual(only(books, required, "query A($n: Int!) { books(first: $n) }"), []);
    assert.deepEqual(only(books, books.replace("n: Int =", "n: Int! ="), "query A($n: Int) { books(filter: { n: $n }) }"), ["risky Filter.n"]);
    assert.deepEqual(only(books, books.replace("enum Status { A B }", "scalar Status"), "query A($f: Filter) { books(filter: $f) }"), ["risky Status"]);
    assert.deepEqual(only(books, books.replace(" schema: Int", ""), "query {\n  schema {\n    id\n  }\n}"), ["breaking Query.schema"]);
    assert.deepEqual(only(books, books.replace(" schema: Int", ""), "{ schema }", "[team].graphql"), ["breaking Query.schema"]);
    at.write("api.graphql", schema);
    git("add", "-A");
    git("commit", "-qm", "c");
    config("app/**/*.graphql");
    // What could hide a break stops the comparison
    at.write("app/c.graphql", "fragment b on Book { isbn }\n");
    assert.match(String(result()["app"]), /^app\/\*\*\/\*\.graphql can't be compared: the fragment "b" is in two files \(app\/deep\/b\.graphql\)|\(app\/c\.graphql\)$/);
    at.write("app/c.graphql", "query {");
    assert.match(String(result()["app"]), /it isn't valid GraphQL from line 1 on \(app\/c\.graphql\)/);
    at.write("app/c.graphql", "type Query { a: Int }");
    assert.match(String(result()["app"]), /aren't all queries/);
    config("none/*.graphql");
    at.write("web.json", { a: 1 });
    assert.deepEqual([result()["app"], result()["web"]], ["none/*.graphql can't be compared: no file is there", "web.json can't be compared: it isn't a manifest of persisted queries (web.json)"]);
  });
});
