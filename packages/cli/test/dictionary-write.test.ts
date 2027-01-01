/** `apiward dictionary write`: the data dictionary made from the APIs, and what happens to one that is there. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadDictionary, parseYaml, toValue } from "@apiward/engine";
import { folder } from "./folder.ts";

const { dir, run } = folder();
const write = (name: string, content: string) => writeFileSync(join(dir, name), content);
const read = (name = "dictionary.yaml") => readFileSync(join(dir, name), "utf8");
const api = (name: string, properties: object, parameters: object[] = []) => write(name, JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/t": { get: { parameters, responses: { 200: { description: "OK" } } } } }, components: { schemas: { T: { type: "object", properties } } } }));
const config = (more = "") => write(".apiward.yaml", `extends: []\n${more}apis:\n  a: { entry: a.json }\n  b: { entry: b.json }\n  c: { entry: c.json }\n`);
const terms = (text = read()) => (toValue(parseYaml(text, "mem:///d.yaml").doc!.root) as { terms: Record<string, any> }).terms;
const fresh = () => rmSync(join(dir, "dictionary.yaml"), { force: true });
const text = { type: "string" };

describe("apiward dictionary write", () => {
  it("registers every name with what most APIs say, and marks the rest", () => {
    api("a.json", { id: { type: "string", format: "uuid", description: "Never\n  changes" }, createdAt: text, both: { type: ["string", "integer", "null"] }, "on": {}, "a: b": text }, [{ name: "page_size", in: "query", description: "How many", schema: { type: "integer" } }]);
    api("b.json", { id: { type: "string", format: "uuid" }, createdAt: text, pageSize: text });
    api("c.json", { id: { type: "integer" }, created_at: text, pageSize: text });
    config();
    fresh();
    const made = run("dictionary", "write");
    assert.equal(made.status, 0, made.all);
    assert.match(made.out, /^Wrote 7 names to dictionary\.yaml\n· 5 names without a meaning/);
    assert.match(made.out, /· 1 name with another type in another API, [^\n]*: id\n· 1 name left out, [^\n]*: created_at \(createdAt\)\nNext: add to \.apiward\.yaml[^]*file: dictionary\.yaml\n$/);
    assert.deepEqual(terms(), {
      "a: b": { means: "", schema: text },
      both: { means: "", schema: { type: ["integer", "string"] } },
      createdAt: { means: "", schema: text },
      id: { means: "Never changes", schema: { type: "string", format: "uuid" } },
      on: { means: "" },
      page_size: { means: "How many", schema: { type: "integer" } },
      pageSize: { means: "", schema: text },
    });
    assert.match(read(), /format: uuid \}\n    # integer in c\n/);

    // Only what differs between the APIs is left to solve
    config("dictionary: { file: dictionary.yaml }\n");
    const checked = run("check", "--format", "json");
    assert.deepEqual(JSON.parse(checked.out).issues.map((i: { message: string }) => i.message).sort(), ["created_at isn't in the data dictionary, which has createdAt", "id is integer here, and string (uuid) in the data dictionary"]);
  });

  it("keeps the names that may differ, without a type", () => {
    config("dictionary: { mayDiffer: { id: x, created_at: y } }\n");
    fresh();
    assert.doesNotMatch(run("dictionary", "write").out, /another/);
    assert.deepEqual([terms()["id"], Object.hasOwn(terms(), "created_at")], [{ means: "Never changes" }, true]);
  });

  it("only adds names later, and leaves all that people wrote", () => {
    config("dictionary: { file: dictionary.yaml }\n");
    const mine = "# Ours\r\nallow: [{ pattern: ^page }]\r\nterms:\r\n    id: # the id\r\n        means: Mine\r\n    createdAt: {}\r\n    gone: {} # old\r\n\r\n# The end\r\nflag: [{ pattern: ^both, message: No }]\r\n";
    write("dictionary.yaml", mine);
    const more = run("dictionary", "write");
    assert.match(more.out, /^Added 2 names to dictionary\.yaml\n[^]*· 1 name in no API any more: gone\n$/);
    const [before, end] = mine.split("    gone: {} # old\r\n") as [string, string];
    const now = read();
    assert.ok(now.startsWith(`${before}    gone: {} # old\r\n    "a: b":\r\n      means: ""\r\n`) && now.endsWith(end), now);
    assert.deepEqual(Object.keys(terms()), ["id", "createdAt", "gone", "a: b", "on"]);
    assert.match(run("dictionary", "write").out, /^Nothing to add to dictionary\.yaml\n· 2 names left out, as apiward check reports them: both, created_at\n/);
    assert.equal(read(), now);
  });

  it("can add to a file without terms, and says when it can't", () => {
    write("dictionary.yaml", "unregistered: warn");
    assert.equal(run("dictionary", "write").status, 0);
    assert.ok(read().startsWith("unregistered: warn\nterms:\n  \"a: b\":\n"));
    for (const [content, why] of [["terms: { id: {} }\n", /names can only be added if terms has each name on a line/], ["terms: 1\n", /terms/]] as const) {
      write("dictionary.yaml", content);
      const r = run("dictionary", "write");
      assert.deepEqual([r.status, read()], [3, content]);
      assert.match(r.all, why);
    }
    assert.match(run("dictionary", "write", "--output", "d.json").err, /only be written as YAML/);
  });

  const from = (files: readonly string[], before?: string, more = "") => {
    write(".apiward.yaml", `extends: []\n${more}apis:\n${files.map((f) => `  ${f}: { entry: ${f}.json }\n`).join("")}`);
    if (before === undefined) rmSync(join(dir, "names.yaml"), { force: true });
    else write("names.yaml", before);
    return run("dictionary", "write", "--output", "names.yaml");
  };
  const number = { type: "integer" };

  it("registers a name only where the file doesn't report it", () => {
    api("p.json", { tmpId: text }, [{ name: "tmpId", in: "query", schema: text }]);
    assert.match(from(["p"], "flag: [{ pattern: ^tmp, in: [property], message: No }]\n").out, /^Added 1 name to names\.yaml\n[^]*· 1 name left out, as apiward check reports it: tmpId as property\n/);
    assert.deepEqual(terms(read("names.yaml")), { tmpId: { means: "", schema: text, in: ["query"] } });
    assert.match(from(["p"], "flag: [{ pattern: ^tmp, message: No }]\n").out, /^Nothing to add to names\.yaml\n· 1 name left out, as apiward check reports it: tmpId\n/);
  });

  const header = (name: string, type = "string") => ({ name, in: "header", schema: { type } });
  /** The check has nothing new to say about what was registered. */
  const messages = (api: string) => {
    write("places.yaml", `extends: []\ndictionary: { file: names.yaml }\napis:\n  p: { entry: ${api}.json }\n`);
    return JSON.parse(run("check", "--config", "places.yaml", "--format", "json").out).issues.map((i: { message: string }) => i.message) as string[];
  };

  it("says where a name counts if it is something else in another place", () => {
    api("p.json", { location: { type: "object" }, userId: text, userid: text, version: text }, [header("Location"), header("Version", "integer"), header("X-Id")]);
    from(["p"], "in: [property, header]\n");
    const all = terms(read("names.yaml"));
    assert.deepEqual([all["location"].in, all["Location"].in, all["X-Id"].in, all["userId"].in, messages("p")], [["property"], ["header"], ["header"], ["property"], []]);
    // Where nothing has to be registered, nothing new is reported
    from(["p"], "in: [property, header]\nunregistered: { header: off }\n");
    assert.deepEqual([terms(read("names.yaml"))["version"].in, messages("p")], [["property"], []]);
    // Another name of something elsewhere
    from(["p"], "in: [property, query]\nterms:\n  who: { in: [query], insteadOf: [userId] }\n");
    assert.deepEqual([terms(read("names.yaml"))["userId"].in, messages("p")], [["property"], []]);
    // A property can be there first
    from(["p"], "in: [property, header]\nterms:\n  xId: {}\n");
    assert.deepEqual(terms(read("names.yaml"))["X-Id"].in, ["header"]);
  });

  it("only recommends a spelling where the file allows it, and only names what the check reports", () => {
    const at = (name: string, place: string) => ({ name, in: place, required: true, schema: text });
    api("p.json", {}, [at("user_id", "path"), at("user_id", "query")]);
    api("q.json", {}, [at("user_id", "path")]);
    api("r.json", {}, [at("userId", "query")]);
    from(["p", "q", "r"], "in: [query, path]\nflag: [{ pattern: _, in: [query], message: No }]\n");
    const all = terms(read("names.yaml"));
    assert.deepEqual([all["user_id"].in, all["userId"].in], [["path"], undefined]);
    // Also if no API has it there
    api("p.json", {}, [at("user_id", "path")]);
    from(["p", "q", "r"], "in: [query, path]\nflag: [{ pattern: _, in: [query], message: No }]\n");
    assert.deepEqual(Object.keys(terms(read("names.yaml"))), ["user_id", "userId"]);
    api("p.json", {}, [at("user_id", "path"), at("user_id", "query")]);
    const off = "in: [property, query, path]\nunregistered: { query: off, path: off }\nterms:\n  userId: { in: [property] }\n  user_ID: {}\n";
    assert.match(from(["p", "r"], off).out, /^names\.yaml has all names already\n(?!·.*left out)/);
  });

  it("leaves a header out if a pattern reports one of its spellings", () => {
    api("p.json", {}, [header("X-Tenant")]);
    api("q.json", {}, [header("x-tenant")]);
    assert.match(from(["p", "q"], "in: [header]\nflag: [{ pattern: ^x-, message: Write X- }]\n").out, /^Nothing to add to names\.yaml\n· 1 name left out, as apiward check reports it: X-Tenant\n/);
  });

  it("follows the places that the file is for", () => {
    api("p.json", { id: text }, [{ name: "page", in: "query", schema: text }, { name: "X-Tenant", in: "header", schema: text }, { name: "x-tenant", in: "header", schema: text }, { name: "session", in: "cookie", schema: text }]);
    from(["p"], "in: [property, header]\n");
    assert.deepEqual(Object.keys(terms(read("names.yaml"))), ["id", "X-Tenant"]);
    from(["p"], "in: [property, header, cookie]\nunregistered: { header: off }\n");
    assert.deepEqual(Object.keys(terms(read("names.yaml"))), ["id", "session"]);
    // What is registered for one place isn't written a second time for another
    assert.match(from(["p"], "in: [property, header]\nterms:\n  id: { in: [header] }\n  x-TENANT: {}\n").out, /^Nothing to add to names\.yaml\n· 1 name left out, [^\n]*: id as property\n(?!·)/);
  });

  it("leaves the comments of the last term with it, and starts from no names", () => {
    api("p.json", {});
    from(["p"]);
    assert.match(read("names.yaml"), /\nterms: \{\}\n$/);
    api("p.json", { zip: text });
    api("q.json", { zip: text });
    api("r.json", { zip: number });
    assert.equal(from(["p", "q", "r"], read("names.yaml")).status, 0);
    assert.match(read("names.yaml"), /\nterms:\n  zip:\n    means: ""\n    schema: \{ type: string \}\n    # integer in r\n$/);
    api("p.json", { zip: text, zone: text });
    const before = `${read("names.yaml")}  # Mine\n`;
    from(["p", "q", "r"], before);
    assert.match(read("names.yaml"), /    # integer in r\n  zone:\n    means: ""\n    schema: \{ type: string \}\n  # Mine\n$/);
  });

  it("counts types together that fit, and shows each use that doesn't", () => {
    for (const [name, x] of Object.entries({ p: number, q: number, r: { type: "string", format: "uuid" }, s: text, t: { type: "string", format: "x" } })) api(`${name}.json`, { x });
    from(["p", "q", "r", "s", "t"]);
    assert.match(read("names.yaml"), /type: string.*\n    # integer in p, q\n/);
    write("t.json", JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: {}, components: { schemas: { A: { properties: { x: text } }, B: { properties: { x: number } } } } }));
    assert.match(from(["r", "s", "t"]).out, /another type in another API/);
    assert.match(read("names.yaml"), /    # integer in t\n/);
  });

  it("follows names that may differ, also once there is a file", () => {
    api("p.json", { id: text, createdAt: text });
    api("q.json", { id: number, created_at: text });
    const more = "dictionary: { file: names.yaml, mayDiffer: { id: x, createdAt: y } }\n";
    assert.match(from(["p", "q"], "terms:\n  id: { schema: { type: string } }\n  createdAt: {}\n", more).out, /^Added 1 name /);
    assert.equal(run("check").status, 0);
  });

  it("uses the file of the config for single files too, and says what to add to the config", () => {
    api("p.json", { a: text });
    from(["p"], "terms:\n  b: {}\n", "dictionary: { file: names.yaml }\n");
    fresh();
    write("names.yaml", "terms:\n  b: {}\n");
    assert.match(run("dictionary", "write", "p.json").out, /^Added 1 name to names\.yaml\n$|^Added 1 name to names\.yaml\n· 1 name without/);
    assert.match(from(["p"], undefined, "dictionary: { mayDiffer: { a: x } }\n").out, /Next: add to dictionary in \.apiward\.yaml, [^\n]*\n  file: names\.yaml\n$/);
  });

  it("only calls a name unused if it has seen all APIs", () => {
    const old = "terms:\n  a: {}\n  b: {}\n";
    assert.match(from(["p"], old).out, /^names\.yaml has all names already\n· 1 name in no API any more: b\n/);
    assert.doesNotMatch(run("dictionary", "write", "--api", "p", "--output", "names.yaml").out, /any more/);
  });

  it("doesn't call a name unused if an API refers to another server", () => {
    write("p.json", JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: {}, components: { schemas: { A: { properties: { a: { $ref: "https://a.test/b.json" } } } } } }));
    assert.doesNotMatch(from(["p"], "terms:\n  a: {}\n  amount: {}\n").out, /any more/);
  });

  it("leaves out wrong spellings in GraphQL, once an API has the right one", () => {
    write("g.graphql", "type A { customerId: ID }\n");
    write("h.graphql", "type B { customer_id: ID, other: ID }\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: names.yaml }\napis:\n  g: { entry: g.graphql }\n  h: { entry: h.graphql }\n");
    write("names.yaml", "in: [property, field]\nterms:\n  customerId: {}\n");
    assert.match(run("dictionary", "write").out, /^Added 1 name to names\.yaml\n[^]*· 1 name left out, as apiward check reports it: customer_id\n/);
    assert.match(run("check").all, /customer_id isn't in the data dictionary/);
    // The order of the terms doesn't matter
    write("names.yaml", "in: [property, field]\nterms:\n  customerId: { in: [field] }\n  customer_id: { in: [property] }\n  other: {}\n");
    write("h.graphql", "type B { CustomerId: ID }\n");
    assert.match(run("check").all, /CustomerId isn't in the data dictionary, which has customerId/);
  });

  it("only takes a name for a wrong spelling where the right one is registered", () => {
    const at = (name: string, place: string) => ({ name, in: place, schema: text, ...(place === "path" ? { required: true } : {}) });
    api("p.json", {}, [at("customerId", "query"), at("customer_id", "path")]);
    assert.match(from(["p"], "terms:\n  customerId: { in: [query] }\n").out, /^Added 1 name /);
    // The case of a header doesn't matter
    api("p.json", {}, [at("request-id", "header"), at("RequestId", "header")]);
    assert.match(from(["p"], "in: [property, header]\nterms:\n  Request-Id: {}\n").out, /1 name left out, as apiward check reports it: RequestId\n/);
    write("g.graphql", "type A { customer_id(customerId: ID): ID }\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: names.yaml }\napis:\n  g: { entry: g.graphql }\n");
    write("names.yaml", "in: [property, field, argument]\nunregistered: { argument: off }\nterms:\n  customerId: { in: [property] }\n");
    assert.match(run("dictionary", "write").out, /^Added 1 name /);
  });

  it("registers a field of GraphQL for arguments too, which filter by it", () => {
    write("g.graphql", "type Order { status: String }\ntype Query { orders: [Order] }\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: names.yaml }\napis:\n  g: { entry: g.graphql }\n");
    for (const places of ["field, argument", "property, field, argument"]) {
      write("g.graphql", "type Order { status: String }\ntype Query { orders: [Order] }\n");
      write("names.yaml", `in: [${places}]\nterms: {}\n`);
      assert.equal(run("dictionary", "write").status, 0);
      assert.equal(/status:\n[^]*in: \[field, argument\]/.test(read("names.yaml")), places.startsWith("property"), read("names.yaml"));
      write("g.graphql", "type Order { status: String }\ntype Query { orders(status: String): [Order] }\n");
      assert.equal(run("check").status, 0);
    }
  });

  it("doesn't read only the first of several OpenAPI files", () => {
    api("p.json", { a: text });
    write(".apiward.yaml", "extends: []\ndictionary: { file: names.yaml }\napis:\n  p: { files: [p.json], format: openapi }\n");
    write("names.yaml", "terms: {}\n");
    assert.match(run("dictionary", "write").err, /p: openapi APIs need an entry file, not a file list\napiward: nothing was written/);
  });

  it("says that GraphQL is left out, and needs none of it then", () => {
    api("p.json", { a: text });
    write("g.graphql", "type A { b: }}}\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: names.yaml, mayDiffer: { a: x } }\napis:\n  p: { entry: p.json }\n  g: { entry: g.graphql }\n  h: { files: [none/*.graphql], format: graphql }\n");
    write("names.yaml", "terms: {}\n");
    const r = run("dictionary", "write");
    assert.match(r.out, /^Added 1 name /, r.err);
    assert.match(r.err, /g: GraphQL, whose names only count with a data dictionary that has field and argument in its in\nh: GraphQL/);
    const compared = run("dictionary");
    assert.equal(compared.status, 0, compared.err);
    assert.doesNotMatch(compared.out, /doesn't need/, "GraphQL can need it");
    write("names.yaml", "in: [field]\nterms: {}\n");
    assert.match(run("dictionary", "write").err, /nothing was written/);
  });

  it("writes the names of GraphQL if the file is for them, also in their own spelling", () => {
    api("p.json", { customer_id: text, size: number });
    mkdirSync(join(dir, "g"));
    write("g/a.graphql", "type Query { customer(customerId: ID!): Customer }\n");
    write("g/b.graphql", 'type Customer { "Who buys" customerId: ID, size: Int, tags: [String] }\n');
    write("names.yaml", "in: [property, parameter, field, argument]\nterms:\n  customer_id: {}\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: names.yaml }\napis:\n  p: { entry: p.json }\n  g: { files: [\"g/*.graphql\"], format: graphql }\n");
    assert.match(run("check").all, /customerId isn't in the data dictionary/);
    assert.match(run("dictionary", "write").out, /^Added 3 names to names\.yaml\n/);
    const now = read("names.yaml");
    assert.match(now, /  customerId:\n    means: "Who buys"\n    in: \[field, argument\]\n/);
    assert.match(now, /  size:\n    means: ""\n    schema: \{ type: integer \}\n/);
    assert.match(now, /  tags:\n    means: ""\n    schema: \{ type: array \}\n    in: \[field, argument\]\n/);
    assert.equal(run("check").status, 0);
    assert.match(run("dictionary").out, /g: GraphQL, whose names only count with a data dictionary/);
  });

  it("lists what except leaves out for nothing, if it has seen all APIs", () => {
    api("p.json", { tmpfsSize: text, isOpen: text, other: text });
    const old = "allow:\n  - { pattern: ^is, except: [^isNot] }\nflag:\n  - { pattern: ^tmp, except: [^tmpfs, ^tmpOld, ther$], message: No }\n  - { pattern: ^tmp, in: [query], except: [^tmpfs], message: No }\n";
    const said = /· 4 patterns in except that no API needs any more: allow\.0\.except\.0 \(\^isNot\), flag\.0\.except\.1 \(\^tmpOld\), flag\.0\.except\.2 \(ther\$\), flag\.1\.except\.0 \(\^tmpfs\)\n/;
    assert.match(from(["p"], old).out, said, "other names, names that the pattern doesn't fit, and those in other places don't count");
    assert.match(run("dictionary", "write", "--output", "names.yaml").out, said, "also when the names are registered");
    assert.doesNotMatch(run("dictionary", "write", "--api", "p", "--output", "names.yaml").out, /except/);
  });

  it("leaves out names that are too long for a key", () => {
    api("p.json", { a: text, ["x".repeat(1100)]: text });
    assert.match(from(["p"]).out, /^Wrote 1 name [^]*· 1 name left out, with more than 500 characters\n/);
  });

  it("writes nothing if an API can't be read", () => {
    const r = run("dictionary", "write", "a.json", "none.json", "--output", "new.yaml");
    assert.equal(r.status, 3);
    assert.match(r.err, /none\.json: [^\n]*\napiward: nothing was written/);
    assert.equal(existsSync(join(dir, "new.yaml")), false);
  });

  it("can't be tricked by a description into other YAML", () => {
    api("evil.json", { "x\n  y": { type: "string", format: "a }\nallow: [{ pattern: . }]", description: "\"\nunregistered: off # \u2028 \u0000" }, __proto__x: text, "": text });
    const r = run("dictionary", "write", "evil.json", "--output", "evil.yaml");
    assert.equal(r.status, 0, r.all);
    const loaded = loadDictionary(read("evil.yaml"), "mem:///evil.yaml");
    assert.deepEqual([loaded.errors, loaded.dictionary?.unregistered.property, loaded.dictionary?.allow.length, loaded.dictionary?.terms.size], [[], "error", 0, 3]);
  });
});
