/** The data dictionary: which names `check` reports, and what is a mistake in the file itself. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { check, dictionaryRule, loadDictionary, MemoryHost, type CheckOptions } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { cpuTime, within } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-dictionary-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const api = (properties: object, parameters: object[] = []) => ({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths: { "/t": { get: { parameters, responses: { 200: { description: "OK" } } } } }, components: { schemas: { T: { type: "object", properties } } } });
const text = { type: "string" };
const named = (...names: string[]) => api(Object.fromEntries(names.map((n) => [n, text])));

async function issues(dictionary: string, description: object, options: Partial<CheckOptions> = {}) {
  const loaded = loadDictionary(dictionary, "mem:///dictionary.yaml");
  assert.ok(loaded.dictionary !== undefined, JSON.stringify(loaded.errors));
  const host = new MemoryHost({ "mem:///a.json": JSON.stringify(description) });
  const result = await check([{ id: "a", entry: "mem:///a.json" }], { packs: [openapiPack], host, rules: [dictionaryRule(loaded.dictionary, openapiPack.names)], ...options });
  return result.issues.filter((i) => i.ruleId === "apiward/dictionary");
}
const found = async (dictionary: string, description: object) => (await issues(dictionary, description)).map((i) => `${i.severity} ${i.message}`);
const errors = (dictionary: string) => loadDictionary(dictionary, "mem:///dictionary.yaml").errors.map((e) => e.message);

describe("the data dictionary", () => {
  it("has to have every name, unless a pattern allows it", async () => {
    const all = named("customerId", "customer_id", "isOpen", "other");
    assert.deepEqual(await found("terms: { customerId: {} }\nallow: [{ pattern: '^is[A-Z]' }]\n", all), ["error customer_id isn't in the data dictionary, which has customerId", "error other isn't in the data dictionary"]);
    assert.deepEqual(await found("unregistered: info\nterms: { customerId: {}, customer_id: {} }\nallow: [{ any: [^is, ^o], except: [er$] }]\n", all), ["info other isn't in the data dictionary"]);
    assert.deepEqual(await found("unregistered: off\n", all), []);
  });

  it("says where a name is, each time", async () => {
    const two = { ...api({ x: text }, [{ name: "page", in: "query", schema: text }]) };
    assert.deepEqual((await issues("{}", two)).map((i) => [i.location.pointer, i.message]), [["/paths/~1t/get/parameters/0", "page isn't in the data dictionary"], ["/components/schemas/T/properties/x", "x isn't in the data dictionary"]]);
    // So a waiver for one place leaves the others
    const page = { get: { parameters: [{ name: "page", in: "query", schema: text }], responses: { 200: { description: "OK" } } } };
    const both = await issues("{}", { ...api({}), paths: { "/a": page, "/b": page } }, { waivers: [{ rule: "apiward/dictionary", pointer: "/paths/~1a", reason: "Old", source: "w" }] });
    assert.deepEqual(both.filter((i) => i.suppressed === undefined).map((i) => i.location.pointer), ["/paths/~1b/get/parameters/0"]);
  });

  it("has the types, and only reports those that contradict it", async () => {
    const dictionary = "terms:\n  id: { schema: { type: string, format: uuid } }\n  n: { schema: { type: [number, string] } }\n  free: {}\n";
    const as = (id: object) => found(dictionary, api({ id, n: { type: "integer" }, free: { type: "boolean" } }));
    assert.deepEqual(await as({ type: "integer" }), ["error id is integer here, and string (uuid) in the data dictionary"]);
    assert.deepEqual(await as({ type: "string", format: "date" }), ["error id is string (date) here, and string (uuid) in the data dictionary"]);
    for (const fine of [{ type: "string", format: "uuid" }, text, {}, { type: ["string", "null"] }, { type: "null" }]) assert.deepEqual(await as(fine), [], JSON.stringify(fine));
  });

  it("knows other names, and names that only add to a registered one", async () => {
    const dictionary = "unregistered: off\nterms:\n  customerID: { insteadOf: [custId], extended: warn }\n  id: {}\n  customerIDType: {}\n";
    assert.deepEqual(await found(dictionary, named("custId", "customerIDName", "oldCustomerID", "old_customer_id", "customerIdentity", "customerIDType", "orderId", "customerIDs", "customerIdsList", "customerID2", "customer")), [
      "error custId is called customerID in the data dictionary",
      "warn customerIDName adds to customerID, which is in the data dictionary; use that, or register the longer name",
      "warn oldCustomerID adds to customerID, which is in the data dictionary; use that, or register the longer name",
      "warn old_customer_id adds to customerID, which is in the data dictionary; use that, or register the longer name",
      "warn customerIDs adds to customerID, which is in the data dictionary; use that, or register the longer name",
      "warn customerIdsList adds to customerID, which is in the data dictionary; use that, or register the longer name",
      "warn customerID2 adds to customerID, which is in the data dictionary; use that, or register the longer name",
    ]);
  });

  it("flags patterns, which can be combined", async () => {
    const dictionary = `unregistered: off
terms: { displayName: {}, legacyStr: {} }
flag:
  - { any: [(Str|Obj)$, ^tmp], except: [^tmpfs], message: No technical types, flags: [nameStr, tmpA], passes: [tmpfsSize, name] }
  - { all: [^customer, Name$], in: [property], severity: warn, message: It has a name already, instead: displayName }
  - { pattern: /^OFF/i, severity: off, message: x }
`;
    assert.deepEqual(await found(dictionary, api({ nameStr: text, legacyStr: text, tmpfsSize: text, customerName: text, customerAge: text, offer: text }, [{ name: "customerFirstName", in: "query", schema: text }])), ["error nameStr: No technical types", "warn customerName: It has a name already; use displayName"]);
  });

  const places = api({ userName: text, tmp_a: text }, [
    { name: "user_name", in: "query", schema: text },
    { name: "id", in: "path", required: true, schema: text },
    { name: "x-tenant", in: "header", schema: { type: "integer" } },
    { name: "Authorization", in: "header", schema: text },
    { name: "sid", in: "cookie", schema: text },
  ]);

  it("is for the places that it names, and headers and cookies only then", async () => {
    assert.deepEqual(await found("terms: { userName: {}, tmp_a: {}, user_name: {}, id: {} }\n", places), []);
    assert.deepEqual(await found("in: [query]\n", places), ["error user_name isn't in the data dictionary"]);
    assert.deepEqual(await found("in: [parameter]\nterms: { id: {} }\n", places), ["error user_name isn't in the data dictionary"]);
    assert.deepEqual(await found("in: [header, cookie]\n", places), ["error x-tenant isn't in the data dictionary", "error sid isn't in the data dictionary"]);
  });

  it("can have a severity for each place, and terms and patterns that count in some", async () => {
    assert.deepEqual(await found("in: [property, parameter, header]\nunregistered: { query: info, parameter: warn, header: off }\nterms: { tmp_a: {} }\n", places), ["info user_name isn't in the data dictionary", "warn id isn't in the data dictionary", "error userName isn't in the data dictionary"]);
    const mixed = "in: [property, query]\nterms: { user_name: { in: [property] }, userName: { in: [query], insteadOf: [tmp_a] } }\nallow: [{ pattern: ^tmp, in: [query] }]\nflag: [{ pattern: _, in: [property], message: We write camelCase }]\n";
    assert.deepEqual(await found(mixed, places), ["error user_name is in the data dictionary for property, but not for query", "error userName is in the data dictionary for query, but not for property", "error tmp_a: We write camelCase"]);
  });

  it("knows a header in any case, and those of answers, also behind a reference", async () => {
    const headers = (dictionary: string) => found(`in: [header]\n${dictionary}`, places);
    assert.deepEqual(await headers("terms: { X-Tenant: { schema: { type: integer } } }\n"), []);
    assert.deepEqual(await headers("terms: { X-Tenant: { schema: { type: string } } }\n"), ["error x-tenant is integer here, and string in the data dictionary"]);
    assert.deepEqual(await headers("terms: { Customer-Area: { insteadOf: [X-Tenant] } }\n"), ["error x-tenant is called Customer-Area in the data dictionary"]);
    const answer = { ...api({}), paths: { "/t": { get: { responses: { 200: { description: "OK", headers: { "Content-Type": { schema: text }, "RateLimit": { $ref: "#/components/headers/Limit" } } } } } } }, components: { headers: { Limit: { schema: { type: "integer" } } } } };
    const all = await issues("in: [header]\nterms: { ratelimit: { schema: { type: string } } }\n", answer);
    assert.deepEqual(all.map((i) => [i.location.pointer, i.message]), [["/paths/~1t/get/responses/200/headers/RateLimit", "RateLimit is integer here, and string in the data dictionary"]]);
  });

  it("finds the headers of an answer, also if it shares them with components", async () => {
    const shared = `components: { headers: &h { X-Bad: { schema: { type: string } } } }\nopenapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths: { /t: { get: { responses: { "200": { description: OK, headers: *h } } } } }\n`;
    const loaded = loadDictionary("in: [header]\n", "mem:///d.yaml");
    const { issues: all } = await check([{ id: "a", entry: "mem:///a.yaml" }], { packs: [openapiPack], host: new MemoryHost({ "mem:///a.yaml": shared }), rules: [dictionaryRule(loaded.dictionary!, openapiPack.names)] });
    assert.deepEqual(all.map((i) => i.message), ["X-Bad isn't in the data dictionary"]);
  });

  it("doesn't take a header for a wrong spelling of a property", async () => {
    const header = api({}, [{ name: "Retry-After", in: "header", schema: text }]);
    assert.deepEqual(await found("in: [property, header]\nterms: { retryAfter: {} }\n", header), ["error Retry-After isn't in the data dictionary"]);
    assert.deepEqual(await found("in: [property, header]\nterms: { RetryAfter: { in: [header] } }\n", header), ["error Retry-After isn't in the data dictionary, which has RetryAfter"]);
    const extended = api({ oldRetryAfter: text }, [{ name: "X-Retry-After", in: "header", schema: text }]);
    assert.deepEqual(await found("in: [property, header]\nunregistered: off\nterms: { retryAfter: { extended: error } }\n", extended), ["error oldRetryAfter adds to retryAfter, which is in the data dictionary; use that, or register the longer name"]);
  });

  it("takes each term for a header if it is only for headers", async () => {
    const two = api({}, [{ name: "X-Tenant-Id", in: "header", schema: text }, { name: "XTenant", in: "header", schema: text }]);
    assert.deepEqual(await found("in: [header]\nunregistered: info\nterms: { X-Tenant: { extended: error } }\n", two), ["error X-Tenant-Id adds to X-Tenant, which is in the data dictionary; use that, or register the longer name", "info XTenant isn't in the data dictionary, which has X-Tenant"]);
  });

  it("still knows the types of properties if there are endlessly many of headers", async () => {
    const headers = Object.fromEntries(Array.from({ length: 1400 }, (_, i) => [`X-${i}`, { schema: { allOf: Array.from({ length: 400 }, () => ({ type: "string" })) } }]));
    const many = { ...api({ zed: { type: "integer" } }), paths: { "/t": { get: { responses: { 200: { description: "OK", headers } } } } } };
    assert.deepEqual(await found("terms: { zed: { schema: { type: string } } }\n", many), ["error zed is integer here, and string in the data dictionary"]);
  });

  it("reads headers and forms of Swagger 2.0", async () => {
    const old = { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/t": { post: { parameters: [{ name: "file", in: "formData", type: "file" }, { name: "X-A", in: "header", type: "string" }], responses: { 200: { description: "OK", headers: { "X-B": { type: "integer" } } } } } } } };
    assert.deepEqual(await found("in: [form, header]\nterms: { X-A: { schema: { type: integer } }, X-B: { schema: { type: string } } }\n", old), ["error file isn't in the data dictionary", "error X-A is string here, and integer in the data dictionary", "error X-B is integer here, and string in the data dictionary"]);
  });

  it("follows a severity that the config gives the rule", async () => {
    const set = await issues("terms: {}\n", named("x"), { overrides: new Map([["apiward/dictionary", "info"]]) });
    assert.deepEqual(set.map((i) => i.severity), ["info"]);
  });

  it("says what is wrong with the file", () => {
    assert.match(errors("terms: { a: { schema: { type: text } } }\n")[0] ?? "", /terms\.a\.schema\.type/);
    assert.deepEqual(errors("terms: { a: { insteadOf: [b, c] }, b: {}, d: { insteadOf: [c] } }\n"), ['terms.a.insteadOf.0: "b" is registered itself', 'terms.d.insteadOf.0: "c" is already another name of a']);
    assert.deepEqual(errors("allow: [{}, { pattern: a, any: [b] }]\n"), ["allow.0: it needs one of pattern, any and all", "allow.1: it needs only one of pattern, any and all"]);
    assert.match(errors("flag: [{ any: [a, '('], message: x }]\n")[0] ?? "", /^flag\.0\.any\.1: .*not a valid regular expression/);
    assert.deepEqual(errors("flag: [{ pattern: ^a, message: x, instead: b }]\n"), ["flag.0.instead: \"b\" isn't registered in terms"]);
    assert.deepEqual(errors("flag: [{ pattern: ^a, message: x, flags: [ab, ba], passes: [ac, ca] }]\n"), ["flag.0.flags.1: \"ba\" isn't reported", 'flag.0.passes.0: "ac" is reported']);
    assert.match(errors(`flag: [{ pattern: "^(a+)+\\\\1$", message: x, passes: [${"a".repeat(60)}b] }]\n`)[0] ?? "", /^flag\.0\.passes\.0: .*takes too long/);
    assert.deepEqual(errors("unregistered: { header: warn }\nterms: { a: { in: [query, cookie] } }\n"), ["unregistered.header: the dictionary isn't for header: add it to in, as in: [property, parameter, header]", "terms.a.in.1: the dictionary isn't for cookie: add it to in, as in: [property, parameter, cookie]"]);
    assert.deepEqual(errors("in: [property]\nflag: [{ pattern: a, in: [parameter], message: x }]\n"), ["flag.0.in.0: the dictionary isn't for parameter: add it to in at the top"]);
    assert.deepEqual(errors("in: [property, query]\nterms: { a: { in: [query], insteadOf: [b] }, b: { in: [property] }, c: { in: [property], insteadOf: [b] } }\n"), ['terms.c.insteadOf.0: "b" is registered itself']);
    assert.deepEqual(errors("in: [header]\nterms: { X-Id: { insteadOf: [x-id] } }\n"), ['terms.X-Id.insteadOf.0: "x-id" is the same header as X-Id']);
    assert.deepEqual(errors("in: [property, header]\nterms: { customerId: { insteadOf: [customerID, custID, custId] } }\n"), []);
    assert.deepEqual(errors("terms: { a: { insteadOf: [b, b] } }\n"), ['terms.a.insteadOf.1: "b" is already another name of a']);
    assert.deepEqual(errors("in: [property, header]\nterms: { Status: {}, status: {} }\n"), ["terms.status: it is the same header as Status: say with in where each of them counts"]);
    assert.deepEqual(errors("in: [property, header]\nterms: { Status: { in: [header] }, status: { in: [property] } }\n"), []);
    for (const wrong of ["unregistered: no-such\n", "unregistered: { query: loud }\n", "unregistered: { body: warn }\n", "in: [body]\n", "in: []\n"]) assert.equal(errors(wrong).length, 1, `${wrong}${errors(wrong).join("\n")}`);
    assert.match(errors("- a\n")[0] ?? "", /the dictionary must be a mapping/);
  });

  it("is checked quickly, whatever the names and patterns are like", async () => {
    const long = `${"aB".repeat(2000)}!`;
    const all = named(...Array.from({ length: 3000 }, (_, i) => `name${i}Of${i}`), ...Array.from({ length: 20 }, (_, i) => `${long}${i}`));
    const terms = Array.from({ length: 2000 }, (_, i) => `  some${i}Long${i}TermOf${i}: { extended: warn }`).join("\n");
    const started = cpuTime();
    const count = (await issues(`terms:\n${terms}\nflag: [{ pattern: '^(a+|[aB]+)+$', message: x }]\n`, all)).length;
    within(cpuTime() - started, 5000, "names");
    assert.equal(count, 3020);
    // More than can be listed is as severe as what it is about
    const many = await issues("unregistered: info\n", api(Object.fromEntries(Array.from({ length: 80_000 }, (_, i) => [`property${i}`, {}]))));
    assert.deepEqual([...new Set(many.map((i) => i.severity))], ["info"]);
    assert.ok(many.some((i) => /more problems \(info\) than can be listed$/.test(i.message)));
  });
});

describe("apiward check with a data dictionary", () => {
  const write = (name: string, content: string) => writeFileSync(join(dir, name), content);
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [MAIN, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    return { status: r.status, all: r.stdout + r.stderr };
  };
  const config = (more = "") => write(".apiward.yaml", `extends: []\n${more}apis:\n  a: { entry: a.json }\n`);
  write("a.json", JSON.stringify(named("customerId", "other")));

  it("uses the file of the config, and says when it can't", () => {
    config("dictionary: { file: dictionary.yaml }\n");
    assert.match(run("check").all, /dictionary\.file: there is no such file/);
    write("dictionary.yaml", "terms: { customerId: {} }\n");
    const one = run("check");
    assert.equal(one.status, 1, one.all);
    assert.match(one.all, /other isn't in the data dictionary/);
    assert.match(run("explain", "--api", "a").all, /error +apiward\/dictionary +\.apiward\.yaml:2/);
    write("dictionary.yaml", "terms: { customerId: {}, other: { schema: 1 } }\n");
    const broken = run("check");
    assert.equal(broken.status, 3);
    assert.match(broken.all, /dictionary\.yaml.*\n?.*terms\.other\.schema/);
    write("dictionary.yaml", "terms: { customerId: {}, other: {} }\n");
    assert.equal(run("check").status, 0);
  });

  it("says that it does nothing for GraphQL", () => {
    write("g.graphql", "type Query { weird_name: String }\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: dictionary.yaml }\napis:\n  g: { entry: g.graphql }\n");
    assert.match(run("check").all, /dictionary\.file: all APIs are GraphQL, and the dictionary only checks OpenAPI so far in \.apiward\.yaml/);
    // Not if it does something for others, whichever APIs are checked this time
    write("dictionary.yaml", "terms: { customerId: {}, other: {} }\n");
    write(".apiward.yaml", "extends: []\ndictionary: { file: dictionary.yaml }\ngate: { mandatory: [apiward/dictionary] }\nrulesets: { own: { extends: [] } }\napis:\n  a: { entry: a.json }\n  g: { entry: g.graphql, ruleset: own }\n");
    for (const only of [[], ["--api", "g"]]) {
      const mixed = run("check", "--strict-config", ...only);
      assert.equal(mixed.status, 0, mixed.all);
    }
  });

  it("can be mandatory, and accept what was there before", () => {
    write("dictionary.yaml", "terms: { customerId: {} }\n");
    config("dictionary: { file: dictionary.yaml }\ngate: { mandatory: [apiward/dictionary] }\n");
    assert.equal(run("check").status, 1);
    config("dictionary: { file: dictionary.yaml }\n");
    assert.equal(run("baseline").status, 0);
    assert.equal(run("check").status, 0);
    config("gate: { mandatory: [apiward/dictionary] }\n");
    assert.match(run("check").all, /"apiward\/dictionary" checks nothing without dictionary\.file in the config/);
    config("rules: { apiward/dictionary: warn }\n");
    assert.match(run("check").all, /"apiward\/dictionary" does nothing without dictionary\.file in the config/);
    assert.match(run("explain", "apiward/dictionary").all, /has to translate/);
  });
});
