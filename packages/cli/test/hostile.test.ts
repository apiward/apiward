import {
  accessPolicy, ApiTooLarge, check, dictionaryRule, diffApis, loadDictionary, MemoryHost, requireRule,
  type ApiGraph, type CheckOptions, type FormatPack, type Rule,
} from "@apiward/engine";
import { definitionAt, linksOf, openapiPack as pack, upgradeOpenApi, usesOf } from "@apiward/format-openapi";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openSession } from "@apiward/docs";
import { folder } from "./folder.ts";
import { hostile } from "./hostile.ts";
import { cpuTime, within } from "./slow-input.ts";

/**
 * Every feature on every hostile description. A new feature goes into `FEATURES`, and a new way to make a small
 * description slow into `hostile.ts`: then all the others are tested with it too.
 */
const VERSION = "3.2.0";
const URI = "mem:///a.json";

interface Input {
  readonly host: MemoryHost;
  readonly graph: ApiGraph;
  /** The same with another answer. */
  readonly changed: ApiGraph;
}

const rules = (options: Partial<CheckOptions>) => async ({ host }: Input) => {
  const { apis } = await check([{ id: "a", entry: URI }], { host, packs: [pack], ...options });
  assert.deepEqual(apis[0]?.toolErrors, []);
};
const rule = (made: Rule) => rules({ rules: [made] });
const { dictionary = assert.fail() } = loadDictionary("terms: { customerId: {} }\nallow: [{ pattern: '^x' }]\n", "mem:///dictionary.yaml");

/** By the functions of a format pack. */
const FEATURES = {
  compliance: rules({}),
  recommended: rules({ recommended: true }),
  attributes: rule(requireRule([
    { name: "a", only: { methods: ["GET", "POST"] }, header: ["x"], query: ["y"], field: ["x-owner", "summary"], property: ["code"] },
    { name: "b", responses: ["2XX"], property: ["code"], responseHeader: ["X-Id"] },
    { name: "c", in: ["webhooks", "callbacks"], header: ["x"], required: true, property: ["code"] },
  ], pack.attributes)),
  access: rule(accessPolicy([{ name: "a", paths: ["/p1*"], tags: ["t1"], needs: "nothing" }, { name: "b", needs: "credentials" }], pack.access)),
  names: rule(dictionaryRule(dictionary, [pack])),
  references: ({ graph }: Input) => pack.references!(graph, VERSION),
  tools: ({ graph }: Input) => pack.tools!(graph, VERSION),
  cases: ({ graph }: Input) => pack.cases!(graph, VERSION, 1).operations[0]?.make(),
  mock: ({ graph }: Input) => pack.mock!(graph, VERSION, { seed: 1, invalidStatus: 422 }).find("POST", "/p1"),
  traffic: ({ graph }: Input) => pack.traffic!(graph, VERSION),
  docs: ({ graph }: Input) => {
    const docs = pack.docs!(graph, VERSION);
    docs.overview();
    docs.operation(0);
  },
  diff: ({ graph, changed }: Input) => diffApis(graph, changed, pack),
} satisfies Partial<Record<keyof FormatPack, (input: Input) => unknown>>;

const MORE: Readonly<Record<string, (input: Input) => unknown>> = {
  ...Object.fromEntries(Object.keys(pack.optional ?? {}).map((name) => [`apiward:${name}`, rules({ optional: [name] })])),
  "diff with descriptions": ({ graph, changed }) => diffApis(graph, changed, pack, { descriptions: true, trace: true }),
  "references in editors": ({ graph }) => {
    const links = linksOf(graph, VERSION);
    const target = definitionAt(links, URI, graph.entry!.text.length / 2);
    return target && usesOf(links, target);
  },
  "search in the docs": ({ graph }) => openSession([{ id: "a", pack, graph }], (uri) => uri).find("a", "no such text"),
  upgrade: ({ host }) => upgradeOpenApi(URI, host, "3.2"),
};

/** They only read the files, or one place in them, and every feature above uses them. */
const PART_OF_ALL = ["detect", "parse", "assemble", "version", "supports", "misspelledVersion", "types", "refOf", "refBeside", "alsoNames", "resolveName"];

async function inputOf(api: Record<string, unknown>): Promise<Input> {
  const read = (description: unknown) => new MemoryHost({ [URI]: JSON.stringify(description) });
  const other = structuredClone(api) as { components: { pathItems: { X: Record<string, Record<string, unknown>> } } };
  const item = other.components.pathItems.X;
  // The last of everything changes, and each operation has one answer more: what is the same can be skipped
  const post = item["post"] as { responses?: Record<string, unknown>; requestBody?: { content: Record<string, unknown> } } | undefined;
  for (const { content, headers } of [...Object.values(post?.responses ?? {}), ...(post?.requestBody ? [post.requestBody] : [])] as Record<string, Record<string, unknown> | undefined>[])
    for (const map of [content, headers]) if (map !== undefined) map[Object.keys(map).at(-1)!] = { schema: { type: "integer" } };
  item["post"] = { ...post, responses: { ...post?.responses, 201: { description: "Created" } } };
  const host = read(api);
  return { host, graph: await pack.assemble(URI, host), changed: await pack.assemble(URI, read(other)) };
}

describe("every feature with small descriptions that are made to take long", () => {
  it("has all features of the format", () => {
    const functions = Object.entries(pack).flatMap(([name, value]) => (typeof value === "function" ? [name] : []));
    assert.deepEqual([...functions, "diff"].filter((name) => !(name in FEATURES) && !PART_OF_ALL.includes(name)), [], "add it to FEATURES");
  });

  for (const [what, make] of Object.entries(hostile()))
    it(what, async () => {
      const input = await inputOf(make());
      const slow: string[] = [];
      for (const [name, run] of Object.entries({ ...FEATURES, ...MORE })) {
        const start = cpuTime();
        try {
          await run(input);
        } catch (e) {
          if (!(e instanceof ApiTooLarge)) throw e;
        }
        try {
          within(cpuTime() - start, 10_000, name);
        } catch (e) {
          slow.push((e as Error).message);
        }
      }
      assert.deepEqual(slow, []);
    });

  it("says that there are too many operations", async () => {
    const api = hostile()["a path item with many operations"]!();
    const { graph, changed } = await inputOf(api);
    const message = "the API has 25,000,000 operations, and at most 1,000,000 are possible here";
    for (const run of [FEATURES.mock, FEATURES.cases, FEATURES.traffic, FEATURES.docs]) assert.throws(() => run({ graph } as Input), (e) => e instanceof ApiTooLarge && e.message === message);
    assert.match(diffApis(graph, changed, pack).toolErrors.join(), /too many/);

    const at = folder({ "a.json": JSON.stringify(api), "a.har": JSON.stringify({ log: { entries: [] } }) });
    for (const args of [["mock", "a.json", "--port", "0"], ["cases", "a.json"], ["verify", "a.har", "--spec", "a.json"]]) {
      const { all, status } = at.run(...args);
      assert.ok(all.includes(message) && status !== 0, `${args[0]}: ${status} ${all}`);
    }
    const session = openSession([{ id: "a", pack, graph }], (uri) => uri);
    assert.deepEqual([session.apis.map((a) => a.problem), session.docs().map((d) => d.problem)], [[`The mock and the documentation can't show this: ${message}.`], [`The mock and the documentation can't show this: ${message}.`]]);
    const { issues } = await check([{ id: "a", entry: URI }], { host: new MemoryHost({ [URI]: JSON.stringify(api) }), packs: [pack], optional: ["kong"] });
    assert.deepEqual(issues.map((i) => [i.ruleId, i.message]), [["kong/too-many-operations", `The rules about Kong don't check this: ${message}`]]);
  });

  it("compares large APIs that share nothing between paths, or much that didn't change", async () => {
    const load = (api: object) => pack.assemble(URI, new MemoryHost({ [URI]: JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, ...api }) }));
    const list = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
    const ok = { responses: { 200: { description: "OK" } } };
    const own = { paths: Object.fromEntries(list(14_000, (i) => [`/p${i}`, { parameters: list(10, (k) => ({ name: `q${k}`, in: "query" })), get: ok, put: ok, post: ok, delete: ok, patch: ok }])) };
    const headers = Object.fromEntries(list(30, (i) => [`X-${i}`, { schema: { type: "string" } }]));
    const names = ["400", "401", "403", "404", "500"];
    const shared = {
      paths: Object.fromEntries(list(11_000, (i) => [`/p${i}`, { get: { responses: Object.fromEntries(names.map((n) => [n, { $ref: `#/components/responses/E${n}` }])) } }])),
      components: { responses: Object.fromEntries(names.map((n) => [`E${n}`, { description: "Error", headers }])) },
    };
    for (const [api, descriptions] of [[own, false], [shared, true]] as const) {
      const { toolErrors, changes } = diffApis(await load(api), await load(api), pack, { descriptions });
      assert.deepEqual([toolErrors, changes], [[], []]);
    }
  });

  it("refuses more changes than can be listed, however the answers are shared", async () => {
    const load = (status: string, one: object) => pack.assemble(URI, new MemoryHost({ [URI]: JSON.stringify({
      openapi: "3.1.0", info: { title: "A", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`/p${i}`, { get: { responses: { [status]: one } } }])),
      components: { responses: { R: { description: "x", headers: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`X-${i}`, { schema: {} }])) }, S: { description: "x" } } },
    }) }));
    const before = await load("200", { $ref: "#/components/responses/R" });
    for (const after of [await load("2XX", { $ref: "#/components/responses/S" }), await load("200", { description: "x" })]) {
      const start = cpuTime();
      assert.match(diffApis(before, after, pack).toolErrors.join(), /^there are more than 1,000,000 changes/);
      within(cpuTime() - start, 15_000);
    }
  });

  it("doesn't compare a large answer for each operation when its status becomes a range", async () => {
    const load = (status: string, type: string) => pack.assemble(URI, new MemoryHost({ [URI]: JSON.stringify({
      openapi: "3.1.0", info: { title: "A", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`/p${i}`, { get: { responses: { [status]: { $ref: "#/components/responses/R" } } } }])),
      components: { responses: { R: { description: "x", headers: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`X-${i}`, { schema: { type: i === 0 ? type : "string" } }])) } } },
    }) }));
    const [b, a] = [await load("200", "string"), await load("2XX", "integer")];
    const start = cpuTime();
    assert.match(diffApis(b, a, pack).toolErrors.join(), /too many media types or headers in common/);
    within(cpuTime() - start, 5000);
  });

  it("lists the changes of a schema that very many answers share", async () => {
    const load = (type: string) => pack.assemble(URI, new MemoryHost({ [URI]: JSON.stringify({
      openapi: "3.1.0", info: { title: "A", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`/p${i}`, { get: { responses: Object.fromEntries(["400", "401", "403", "404", "500"].map((n) => [n, { $ref: `#/components/responses/E${n}` }])) } }])),
      components: {
        responses: Object.fromEntries(["400", "401", "403", "404", "500"].map((n) => [`E${n}`, { description: "x", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } }])),
        schemas: { Error: { type: "object", properties: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, { type }])) } },
      },
    }) }));
    const { toolErrors, changes } = diffApis(await load("string"), await load("integer"), pack);
    assert.deepEqual([toolErrors, changes.length], [[], 21]);
  });

  it("compares answers that were shared and are written out now", async () => {
    const error = (also: object) => ({ description: "Error", headers: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`X-${i}`, { schema: { type: "string" } }]).concat(Object.entries(also))) });
    const load = (one: (name: string) => object) => pack.assemble(URI, new MemoryHost({ [URI]: JSON.stringify({
      openapi: "3.1.0", info: { title: "A", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`/p${i}`, { get: { responses: { 400: one("E4"), 500: one("E5") } } }])),
      components: { responses: { E4: error({}), E5: error({}) } },
    }) }));
    const shared = await load((name) => ({ $ref: `#/components/responses/${name}` }));
    const more = diffApis(shared, await load(() => error({ "X-New": { schema: { type: "string" } } })), pack);
    assert.deepEqual([more.toolErrors, more.changes.length], [[], 2000]);
    const same = diffApis(shared, await load(() => error({})), pack, { descriptions: true });
    assert.deepEqual([same.toolErrors, same.changes], [[], []]);
  });

  it("compares a large API whose operations share their errors", async () => {
    const error = { description: "Error", headers: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`X-${i}`, { schema: { type: "string" } }])), content: { "application/json": { schema: { type: "object" } } } };
    const names = ["400", "401", "403", "404", "500"];
    const load = (also: object) => pack.assemble(URI, new MemoryHost({ [URI]: JSON.stringify({
      openapi: "3.1.0", info: { title: "A", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`/p${i}`, { get: { responses: Object.fromEntries(names.map((n) => [n, { $ref: `#/components/responses/E${n}` }])) } }])),
      components: { responses: Object.fromEntries(names.map((n) => [`E${n}`, { ...error, headers: { ...error.headers, ...also } }])) },
    }) }));
    const [b, same, a] = [await load({}), await load({}), await load({ "X-New": { schema: { type: "string" } } })];
    assert.deepEqual([diffApis(b, same, pack).toolErrors, diffApis(b, same, pack).changes], [[], []]);
    const { toolErrors, changes } = diffApis(b, a, pack);
    assert.deepEqual([toolErrors, changes.length], [[], 50_000]);
  });
});
