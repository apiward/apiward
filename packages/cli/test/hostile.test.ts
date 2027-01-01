import {
  accessPolicy, check, dictionaryRule, diffApis, loadDictionary, MemoryHost, requireRule,
  type ApiGraph, type CheckOptions, type FormatPack, type Rule,
} from "@apiward/engine";
import { openapiPack as pack, upgradeOpenApi } from "@apiward/format-openapi";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TrafficCheck } from "../../engine/src/traffic.ts";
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
  ], pack.attributes)),
  access: rule(accessPolicy([{ name: "a", paths: ["/p1*"], tags: ["t1"], needs: "nothing" }, { name: "b", needs: "credentials" }], pack.access)),
  names: rule(dictionaryRule(dictionary, pack.names)),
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
        await run(input);
        try {
          within(cpuTime() - start, 10_000, name);
        } catch (e) {
          slow.push((e as Error).message);
        }
      }
      assert.deepEqual(slow, []);
    });

  it("says what is left out", async () => {
    const { graph, changed } = await inputOf(hostile()["a path item with many operations"]!());
    const left = /^the API is too large, so 24,750,000 of its operations are left out$/;
    for (const { problems } of [pack.mock!(graph, VERSION, { seed: 1, invalidStatus: 422 }), pack.cases!(graph, VERSION, 1), pack.traffic!(graph, VERSION)])
      assert.ok(problems.some((p) => left.test(p.message)));
    assert.equal(pack.docs!(graph, VERSION).overview().left, 24_750_000);
    assert.match(diffApis(graph, changed, pack).toolErrors.join(), /too many/);
  });

  it("doesn't say that a request isn't in the contract when it can be one of those left out", async () => {
    const exchange = { at: "1", origin: "https://a.example.com", method: "M1", query: "", path: "/p4999", headers: {}, status: 200, answerHeaders: {} };
    const told = async (name: string) => {
      const { graph } = await inputOf(hostile()[name]!());
      return new TrafficCheck(graph, pack.traffic!(graph, VERSION)).addUnknown({}, exchange, "/p4999");
    };
    assert.deepEqual([await told("a path item with many operations"), await told("many tags")], [false, true]);
  });

  it("says it once for all rules of Kong", async () => {
    const api = JSON.stringify(hostile()["a path item with many operations"]!());
    const { issues } = await check([{ id: "a", entry: URI }], { host: new MemoryHost({ [URI]: api }), packs: [pack], optional: ["kong"] });
    assert.deepEqual(issues.filter((i) => i.message.includes("too large")).map((i) => [i.ruleId, i.message]), [["kong/paths-required", "The API is too large for the rules about Kong, so 24,950,000 of its operations aren't looked at"]]);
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
