import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { accessPolicy, check, loadConfig, MemoryHost, type AccessClass } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { quick } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-policy-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [MAIN, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

const responses = { 200: { description: "OK" } };
const securitySchemes = { oauth: { type: "oauth2", flows: {} }, key: { type: "apiKey", in: "header", name: "X-Key" } };
const api = (paths: Record<string, unknown>, more: object = {}) => ({ openapi: "3.1.0", info: { title: "A", version: "1" }, components: { securitySchemes }, paths, ...more });
const op = (security?: unknown, more: object = {}) => ({ responses, ...(security !== undefined ? { security } : {}), ...more });

const issues = async (classes: readonly AccessClass[], description: object, id = "shop", others: Record<string, unknown> = {}) => {
  const files = Object.fromEntries(Object.entries({ "a.json": description, ...others }).map(([name, value]) => [`mem:///${name}`, JSON.stringify(value)]));
  const result = await check([{ id, entry: "mem:///a.json" }], { packs: [openapiPack], host: new MemoryHost(files), rules: [accessPolicy(classes, openapiPack.access)] });
  return result.issues.filter((i) => i.ruleId === "apiward/access-policy");
};
const messages = async (...args: Parameters<typeof issues>) => (await issues(...args)).map((i) => i.message);
/** The operations that are reported. */
const reported = async (...args: Parameters<typeof issues>) => (await messages(...args)).map((m) => m.split(" ").slice(0, 2).join(" "));

describe("the access policy", () => {
  it("reports what asks for less than its class needs", async () => {
    const rest = [{ name: "rest", needs: "credentials" }] as const;
    const is = "is \"rest\" in the access policy, which needs credentials, but";
    assert.deepEqual(await messages(rest, api({ "/a": { get: op([]) }, "/b": { get: op() }, "/c": { get: op([{}, { key: [] }]) }, "/d": { get: op([{ key: [] }]) } })), [
      `GET /a ${is} it is public`, `GET /b ${is} the contract says nothing about its security`, `GET /c ${is} it also works without credentials`,
    ]);
    // From the whole API
    assert.deepEqual(await reported(rest, api({ "/a": { get: op() }, "/b": { get: op([]) } }, { security: [{ key: [] }] })), ["GET /b"]);
    assert.deepEqual(await reported([{ name: "open", needs: "nothing" }], api({ "/a": { get: op([]) }, "/b": { get: op() }, "/d": { get: op([{ key: [] }]) } })), []);
  });

  it("needs each way in to be good enough", async () => {
    const admin = [{ name: "admin", needs: [{ oauth: ["admin"] }, { key: [], oauth: [] }] }] as const;
    const of = async (security: unknown) => (await messages(admin, api({ "/a": { get: op(security) } }))).map((m) => m.split("but ")[1]);
    for (const good of [[{ oauth: ["admin"] }], [{ oauth: ["read", "admin"] }], [{ oauth: [], key: [] }], [{ oauth: ["admin"] }, { oauth: ["read"], key: [] }]]) assert.deepEqual(await of(good), [], JSON.stringify(good));
    assert.deepEqual(await of([{ oauth: ["admin"] }, { key: [] }]), ["key is enough"]);
    assert.deepEqual(await of([{ oauth: ["read"] }]), ["oauth (read) is enough"]);
    assert.deepEqual(await of([]), ["it is public"]);
    // By address, since 3.2
    const byAddress = { ...api({ "/a": { get: op([{ "#/components/securitySchemes/oauth": ["admin"] }]) } }), openapi: "3.2.0" };
    assert.deepEqual(await messages(admin, byAddress), []);
    const twice = { ...api({ "/a": { get: op([{ oauth: ["read"], "#/components/securitySchemes/oauth": ["admin"] }]) } }), openapi: "3.2.0" };
    assert.deepEqual(await messages(admin, twice), []);
    const referred = { ...byAddress, components: { securitySchemes: { oauth: { $ref: "common.json#/components/securitySchemes/corp" } } } };
    assert.deepEqual(await messages(admin, referred, "shop", { "common.json": { components: { securitySchemes: { corp: securitySchemes.oauth } } } }), []);
  });

  it("isn't accepted by a baseline once there is another weak way", async () => {
    const admin = [{ name: "admin", needs: [{ oauth: ["admin"] }] }] as const;
    const of = async (security: unknown) => (await issues(admin, api({ "/a": { get: op(security) } })))[0]?.fingerprint;
    const long = Array.from({ length: 100 }, (_, i) => `scope-${i}`);
    assert.notEqual(await of([{ key: [] }]), await of([{ key: [] }, { guest: [] }]));
    assert.notEqual(await of([{ key: long }]), await of([{ key: long }, { zoo: [] }]));
    assert.equal(await of([{ key: [] }, { guest: [] }]), await of([{ guest: [] }, { key: [] }]));
    assert.equal(await of([{ key: [], oauth: ["read", "write"] }]), await of([{ oauth: ["write", "read"], key: [] }]));
  });

  it("takes the first class that fits", async () => {
    const classes: AccessClass[] = [
      { name: "admin", tags: ["admin"], needs: [{ oauth: [] }] },
      { name: "open", paths: ["/items/**", "/v*/status"], methods: ["get"], needs: "nothing" },
      { name: "order", paths: ["/orders/{id}"], needs: "credentials" },
    ];
    const paths = { "/items": { get: op([]), post: op([]) }, "/items/{a}/b": { get: op([]) }, "/items/x": { get: op([], { tags: ["admin"] }) }, "/v2/status": { get: op([]) }, "/v2/x/status": { get: op([]) }, "/orders/{orderId}": { get: op([{ key: [] }]) }, "/itemsx": { get: op([]) } };
    assert.deepEqual((await messages(classes, api(paths))).map((m) => m.replace(/ which.*| of the.*/, "")).sort(), [
      "GET /items/x is \"admin\" in the access policy,", "GET /itemsx fits no class", "GET /v2/x/status fits no class", "POST /items fits no class",
    ]);
  });

  it("can have classes for some APIs", async () => {
    const classes: AccessClass[] = [{ name: "inside", apis: ["*-internal"], needs: "nothing" }, { name: "rest", needs: "credentials" }];
    const description = api({ "/a": { get: op([]) } });
    assert.deepEqual([await reported(classes, description, "shop-internal"), await reported(classes, description, "shop")], [[], ["GET /a"]]);
  });

  it("is reported where the security is", async () => {
    const rest: AccessClass[] = [{ name: "rest", needs: "credentials" }];
    const places = async (...args: [object, Record<string, unknown>?]) => (await issues(rest, args[0], "shop", args[1])).map((i) => [i.location.uri, i.location.pointer]);
    assert.deepEqual(await places(api({ "/a": { get: op([]), post: op() } })), [["mem:///a.json", "/paths/~1a/get/security"], ["mem:///a.json", "/paths/~1a/post"]]);
    assert.deepEqual(await places(api({ "/a": { $ref: "p.json" } }), { "p.json": { get: op([]) } }), [["mem:///a.json", "/paths/~1a"]]);
    // What can't be seen: a waiver there isn't one for other paths
    assert.deepEqual(await places(api({ "/a": { $ref: "gone.json" } })), [["mem:///a.json", "/paths/~1a"]]);
    // Swagger 2.0, and other methods
    assert.deepEqual(await places({ swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/a": { get: op([]) } } }), [["mem:///a.json", "/paths/~1a/get/security"]]);
    assert.deepEqual(await places({ ...api({ "/a": { additionalOperations: { COPY: op([]) } } }), openapi: "3.2.0" }), [["mem:///a.json", "/paths/~1a/additionalOperations/COPY/security"]]);
  });

  it("says what it can't see", async () => {
    const found = await messages([{ name: "rest", needs: "credentials" }], api({ "/a": { $ref: "p.json", post: op([]) }, "/b": { $ref: "gone.json" } }), "shop", { "p.json": { get: op([{ key: [] }]) } });
    assert.equal(found.length, 2);
    // Some tools follow it
    const operation = await messages([{ name: "rest", needs: "credentials" }], api({ "/ref": { get: { $ref: "op.json" } } }, { security: [{ key: [] }] }), "shop", { "op.json": op([]) });
    assert.equal(operation.filter((m) => /what some operations of \/ref ask for.*: GET/.test(m)).length, 1, operation.join("\n"));
    // What can only be read in part
    const unclear = async (item: object) => (await messages([{ name: "rest", needs: "credentials" }], { ...api({ "/a": item }), openapi: "3.2.0" })).filter((m) => /nobody can tell|can't be read/.test(m)).map((m) => m.split(": ").at(-1));
    assert.deepEqual(await unclear({ get: op([{ key: [] }]) }), []);
    for (const security of [[{ key: [] }, null], [{ typo: [] }], [{ key: "read" }]]) assert.deepEqual(await unclear({ get: op(security), post: op([{ key: [] }]) }), ["GET"], JSON.stringify(security));
    assert.deepEqual(await unclear({ get: op([{ key: [] }]), additionalOperations: { GET: op([{ key: [] }]), COPY: { $ref: "gone.json" }, "A B": op([]) } }), ["GET, COPY, A B"]);
    const purge: AccessClass[] = [{ name: "purge", methods: ["PURGE"], needs: "credentials" }, { name: "rest", needs: "nothing" }];
    for (const [additionalOperations, n] of [[{ $ref: "gone.json" }, 1], [1, 1], [{ COPY: op([]) }, 0]] as const) assert.equal((await messages(purge, { ...api({ "/a": { additionalOperations } }), openapi: "3.2.0" })).length, n);
    const many = async (n: number) => (await issues([{ name: "rest", needs: "credentials" }], { ...api({ "/a": { additionalOperations: Object.fromEntries(Array.from({ length: n }, (_, i) => [`M${i}`, { $ref: "gone.json" }])) } }), openapi: "3.2.0" }))[0]?.fingerprint;
    assert.notEqual(await many(21), await many(22));
    assert.ok((await reported([{ name: "rest", needs: "credentials" }], { ...api({ "/a": { get: op([]), additionalOperations: { GET: op([{ key: [] }]) } } }), openapi: "3.2.0" })).includes("GET /a"));
    // Next to the second of two references
    const chain = await messages([{ name: "rest", needs: "credentials" }], api({ "/a": { $ref: "p.json" } }), "shop", { "p.json": { $ref: "q.json", post: op([]) }, "q.json": { get: op([{ key: [] }]) } });
    assert.deepEqual(chain.map((m) => /next to it, which aren't listed: POST/.test(m)), [true]);
    assert.ok(found.every((m) => m.startsWith("The access policy can't be checked everywhere: ")), found.join("\n"));
  });

  it("doesn't mind what it can't see where everything may be public", async () => {
    const description = api({ "/items": { $ref: "p.json", post: op([]) } });
    const others = { "p.json": { get: op([{ key: [] }]) } };
    const count = async (...classes: AccessClass[]) => (await messages(classes, description, "shop", others)).length;
    const rest = { name: "rest", needs: "credentials" } as const;
    assert.equal(await count({ name: "open", paths: ["/items/**"], needs: "nothing" }, rest), 0);
    assert.equal(await count({ name: "open", paths: ["/items/**"], methods: ["POST"], needs: "nothing" }, rest), 0);
    assert.equal(await count({ name: "open", paths: ["/items/**"], methods: ["GET"], needs: "nothing" }, rest), 1);
    assert.equal(await count({ name: "open", tags: ["open"], needs: "nothing" }, rest), 1);
    assert.equal(await count({ name: "all", needs: "nothing" }), 0);
  });

  it("stops with thousands of paths that share thousands of operations", async () => {
    const each = (make: (i: number) => [string, object]) => Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => make(i)));
    const shared = api(each((i) => [`/p${i}`, { $ref: "#/components/pathItems/x" }]) as Record<string, unknown>, { openapi: "3.2.0", components: { securitySchemes, pathItems: { x: { additionalOperations: each((i) => [`M${i}`, op([{ key: [] }])]) } } } });
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(shared) }));
    const rule = accessPolicy([{ name: "rest", needs: "credentials" }], openapiPack.access);
    let last = "";
    quick("shared operations", () => rule.create({ graph, api: { id: "a", format: "openapi", version: "3.2.0" }, reportAt: (_d: unknown, _p: unknown, _n: unknown, message: string) => void (last = message) } as never).end?.());
    assert.match(last, /can't be checked everywhere: the API is too large, so 99,950,000 of its operations aren't listed/);
    // A long name of a method, for thousands of paths
    const named = { ...shared, components: { securitySchemes, pathItems: { x: { additionalOperations: { ["M".repeat(1_000_000)]: 1 } } } } };
    const long = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(named) }));
    quick("a long method", () => assert.ok(openapiPack.access!(long, "3.2.0").problems.every((p) => p.length < 300)));
  });

  it("takes all that fit, and no more", async () => {
    const paths = Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`/p${i}`, { $ref: "#/components/pathItems/x" }]));
    const of = async (more: object) => (await messages([{ name: "rest", needs: "credentials" }], api({ ...paths, ...more }, { components: { securitySchemes, pathItems: { x: { get: op([{ key: [] }]) }, none: {} } } }))).length;
    assert.deepEqual([await of({}), await of({ "/more": { get: op([{ key: [] }]) } })], [0, 1]);
    // What is next to a reference isn't forgotten then
    assert.equal(await of({ "/z": { $ref: "#/components/pathItems/none", post: op([]) } }), 1);
  });

  it("writes a long path once, whatever is there", async () => {
    const additionalOperations = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`M${i}`, op([])]));
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ ...api({ [`/${"a".repeat(100_000)}`]: { additionalOperations } }), openapi: "3.2.0" }) }));
    const rule = accessPolicy([{ name: "x", paths: ["/**/b"], needs: "nothing" }, { name: "rest", needs: "credentials" }], openapiPack.access);
    const found: string[] = [];
    quick("a long path", () => rule.create({ graph, api: { id: "a", format: "openapi", version: "3.2.0" }, reportAt: (_d: unknown, _p: unknown, _n: unknown, message: string) => void found.push(message) } as never).end?.());
    assert.ok(found.length < 100 && found.every((m) => m.length < 500), `${found.length}`);
    assert.match(found.at(-1) ?? "", /^The access policy has [\d,]+ more problems than can be listed/);
  });

  it("takes no longer with patterns and descriptions made for that", async () => {
    const long = "/a".repeat(2000);
    const paths = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${long}/${"b".repeat(2000)}${i}`, { get: op([]) }]));
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(api(paths)) }));
    const rule = accessPolicy([{ name: "x", paths: ["/**/a/**/a/**/a/**/*b*b*b*c"], needs: "nothing" }], openapiPack.access);
    let found = 0;
    quick("patterns", () => rule.create({ graph, api: { id: "a", format: "openapi", version: "3.1.0" }, reportAt: () => void found++ } as never).end?.());
    assert.equal(found, 50);
    // One long list of tags for many operations
    const shared = { ...api({}), components: { pathItems: { x: { get: op([], { tags: Array.from({ length: 50_000 }, (_, i) => `t${i}`) }) } } }, paths: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`/p${i}`, { $ref: "#/components/pathItems/x" }])) };
    const many = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify(shared) }));
    const tagged = accessPolicy([{ name: "x", tags: ["none"], needs: "nothing" }, { name: "y", tags: ["other"], needs: "nothing" }], openapiPack.access);
    quick("tags", () => tagged.create({ graph: many, api: { id: "a", format: "openapi", version: "3.1.0" }, reportAt: () => void found++ } as never).end?.());
    assert.equal(found, 10_050);
  });
});

describe("access in .apiward.yaml", () => {
  const problems = (access: string) => loadConfig(`apis: {}\naccess: ${access}\n`, "file:///c/.apiward.yaml").errors.map((e) => e.message);
  it("is checked", () => {
    assert.deepEqual(problems("{ a: { paths: [/x], needs: nothing }, b: { needs: [{ oauth: [a] }] } }"), []);
    assert.match(problems("{ a: { needs: credentials }, b: { needs: nothing } }").join(), /access\.b: nothing is left for it, because a before it/);
    for (const wrong of ["{}", "{ a: {} }", "{ a: { needs: public } }", "{ a: { needs: [] } }", "{ a: { needs: [{}] } }", "{ a: { path: [/x], needs: nothing } }", "{ a: { paths: [x], needs: nothing } }", "{ 1: { needs: nothing } }", "{ a: { methods: ['*'], needs: nothing } }"]) assert.notDeepEqual(problems(wrong), [], wrong);
  });

  it("is used by check and explain, with severities, waivers and gates", () => {
    writeFileSync(join(dir, "a.json"), JSON.stringify(api({ "/a": { get: op([]) } })));
    const config = (more: string, access = "access: { rest: { needs: credentials } }\n") => writeFileSync(join(dir, ".apiward.yaml"), `extends: []\napis: { shop: { entry: a.json } }\n${access}${more}`);
    config("");
    const failed = run("check");
    assert.equal(failed.status, 1, failed.err);
    assert.match(failed.out, /GET \/a is "rest" in the access policy/);
    assert.match(run("explain", "--api", "shop").out, /error +apiward\/access-policy +\.apiward\.yaml:3/);
    config("rules: { apiward/access-policy: warn }\n");
    assert.equal(run("check").status, 0);
    config("gate: { mandatory: [specification] }\n");
    assert.equal(run("check").status, 0);
    config("gate: { mandatory: [apiward/access-policy] }\n");
    assert.equal(run("check").status, 1);
    config("", "access: { pay: { apis: [shp, 's*'], needs: nothing }, rest: { needs: credentials } }\n");
    const typo = run("check");
    assert.match(typo.err + typo.out, /access\.pay: no API is called "shp" in \.apiward\.yaml/);
    assert.doesNotMatch(typo.err + typo.out, /"s\*"/);
    writeFileSync(join(dir, "g.graphql"), "type Query { a: Int }\n");
    writeFileSync(join(dir, ".apiward.yaml"), "extends: []\napis: { g: { files: [g.graphql] } }\naccess: { pay: { apis: [g], needs: credentials } }\n");
    const silent = run("check");
    assert.match(silent.err + silent.out, /access\.pay: "g" is GraphQL, and access only checks OpenAPI/);
    // The policy says nothing about GraphQL
    writeFileSync(join(dir, "g.graphql"), "type Query { a: Int }\n");
    writeFileSync(join(dir, ".apiward.yaml"), "extends: []\napis: { g: { files: [g.graphql], gate: { mandatory: [apiward/access-policy] } } }\naccess: { rest: { needs: credentials } }\n");
    const graphql = run("check");
    assert.deepEqual([graphql.status, /"apiward\/access-policy" checks nothing for GraphQL/.test(graphql.err)], [3, true], graphql.err);
    writeFileSync(join(dir, "g.graphql"), "type Query { a: Int }\n");
    writeFileSync(join(dir, ".apiward.yaml"), "extends: []\napis: { g: { entry: g.graphql, gate: { mandatory: [apiward/access-policy] } } }\naccess: { rest: { needs: credentials } }\n");
    assert.match(run("check").err, /checks nothing for GraphQL/);
    // The project's gate is for the others too, also if only this one is checked
    writeFileSync(join(dir, ".apiward.yaml"), "extends: []\ngate: { mandatory: [apiward/access-policy] }\napis: { g: { files: [g.graphql] }, shop: { entry: a.json } }\naccess: { rest: { needs: credentials } }\n");
    assert.equal(run("check", "--config", ".apiward.yaml", "g.graphql").status, 0);
    // A file that isn't an API of the config
    writeFileSync(join(dir, "copy.json"), JSON.stringify(api({ "/a": { get: op([]) } })));
    config("", "access: { inside: { apis: [shop], needs: credentials }, rest: { needs: nothing } }\n");
    const copy = run("check", "--config", ".apiward.yaml", "copy.json");
    assert.match(copy.err + copy.out, /copy\.json: not an API of the config, so access there can take another class than one with apis \(inside\)/);
    // Another rule set doesn't take it away
    writeFileSync(join(dir, ".apiward.yaml"), "apis: { shop: { entry: a.json, ruleset: gateway } }\nrulesets: { gateway: { extends: [] } }\naccess: { rest: { needs: credentials } }\n");
    assert.equal(run("check").status, 1);
    // Without a policy
    config("gate: { mandatory: [apiward/access-policy] }\n", "");
    assert.match(run("check").err, /"apiward\/access-policy" checks nothing without access in the config/);
    config("rules: { apiward/access-policy: warn }\n", "");
    const none = run("check");
    assert.match(none.err + none.out, /"apiward\/access-policy" does nothing without access in the config/);
    assert.match(run("explain", "--api", "shop").out, /apiward\/access-policy +needs access in the config/);
    assert.match(run("explain", "apiward/access-policy").out, /open to people who shouldn't use it/);
  });

  it("would report our own services if one of their operations became public", async () => {
    const root = new URL("../../../contracts/", import.meta.url);
    const { readFileSync } = await import("node:fs");
    const { config } = loadConfig(readFileSync(new URL(".apiward.yaml", root), "utf8"), pathToFileURL(fileURLToPath(new URL(".apiward.yaml", root))).href);
    const checks = JSON.parse(readFileSync(new URL("checks.json", root), "utf8"));
    assert.deepEqual(await reported(config?.access ?? [], checks, "checks"), []);
    checks.paths["/v1/diff"].post.security = [];
    assert.deepEqual(await reported(config?.access ?? [], checks, "checks"), ["POST /v1/diff"]);
  });
});
