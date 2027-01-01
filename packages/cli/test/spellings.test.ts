import { dictionaryRule, check, diffApis, loadDictionary, MemoryHost, requireRule, type ApiDocs, type ApiGraph, type Exchange, type FormatPack } from "@apiward/engine";
import { openapiPack as pack } from "@apiward/format-openapi";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lostPlaces, places, spellings, type Place, type Spelling } from "./spellings.ts";

/**
 * Every feature that looks at properties has to find one in every way to write it, and in every place. A new feature
 * goes into `FINDS`, and a new way or place into `spellings.ts`. What a feature leaves out on purpose is in `EXCEPT`.
 */
const VERSION = "3.2.0";
const URI = "mem:///a.json";
const NAME = "zcode";
const object = (type: string, description = "") => ({ type: "object", required: [NAME], properties: { [NAME]: { type, description } } });
const text = (value: unknown) => JSON.stringify(value) ?? "";

interface Input {
  readonly host: MemoryHost;
  readonly graph: ApiGraph;
  /** The same with another type of the property. */
  readonly other: ApiGraph;
  /** The same with another description of the property. */
  readonly described: ApiGraph;
  readonly place: Place;
  readonly value: Spelling["value"];
}

async function load({ paths, components = {} }: Pick<Place, "paths" | "components">, { schemas = {}, files = {} }: Partial<Spelling> = {}) {
  const api = { openapi: VERSION, info: { title: "A", version: "1" }, paths, components: { ...components, schemas } };
  const host = new MemoryHost({ [URI]: text(api), ...Object.fromEntries(Object.entries(files).map(([name, file]) => [`mem:///${name}`, text(file)])) });
  return { host, graph: await pack.assemble(URI, host) };
}

/** Opens everything that can be opened. */
function shows(docs: ApiDocs): boolean {
  const opened = new Set<string>();
  const look = (x: unknown): boolean => {
    if (typeof x !== "object" || x === null) return false;
    const { name, more } = x as { name?: unknown; more?: unknown };
    if (name === NAME) return true;
    if (typeof more === "string" && !opened.has(more)) {
      opened.add(more);
      if (look(docs.schema(more))) return true;
    }
    return Object.values(x).some(look);
  };
  return look(docs.operation(0));
}

const { dictionary = assert.fail() } = loadDictionary("terms: { customerId: {} }\n", "mem:///dictionary.yaml");
const issuesOf = async ({ host }: Pick<Input, "host">, rule: ReturnType<typeof dictionaryRule>) => (await check([{ id: "a", entry: URI }], { host, packs: [pack], rules: [rule] })).issues.filter((i) => i.ruleId === rule.meta.id);

/** By the functions of a format pack. Undefined where a feature doesn't look. */
const FINDS = {
  names: async (input: Input) => (await issuesOf(input, dictionaryRule(dictionary, [pack]))).some((i) => i.message.includes(NAME)),
  attributes: async (input: Input) => {
    const entry = input.place.request ? { name: "a" } : { name: "a", responses: ["2XX", "default"] };
    const has = async (property: string) => (await issuesOf(input, requireRule([{ ...entry, property: [property] }], pack.attributes))).length === 0;
    return (await has(NAME)) && !(await has("another"));
  },
  diff: ({ graph, other }: Input) => diffApis(graph, other, pack).changes.length > 0,
  docs: ({ graph }: Input) => shows(pack.docs!(graph, VERSION)),
  mock: ({ graph, place, value }: Input) => {
    const operation = pack.mock!(graph, VERSION, { seed: 1, invalidStatus: 422 }).find("POST", "/p");
    if (operation === undefined || "allow" in operation) return false;
    const answer = (body: string) => operation.answer({ path: "/p", query: "", headers: place.request ? { "content-type": place.type } : {}, body });
    if (!place.request) return answer("").body.includes(NAME);
    return answer(text(value({ [NAME]: 5 }))).status === 422 && answer(text(value({ [NAME]: "a" }))).status !== 422;
  },
  cases: ({ graph, place }: Input) => (place.request ? text(pack.cases!(graph, VERSION, 1).operations[0]?.make()).includes(NAME) : undefined),
  traffic: ({ graph, place, value }: Input) => {
    const [site] = pack.traffic!(graph, VERSION).sites;
    const mistakes = (type: unknown) => {
      const [sent, type_] = [text(value({ [NAME]: type })), { "content-type": place.type }];
      const exchange: Exchange = { at: "1", method: "POST", path: "/p", query: "", status: 200, ...(place.request ? { headers: type_, body: sent, answerHeaders: {}, answerBody: "" } : { headers: {}, body: "", answerHeaders: type_, answerBody: sent }) };
      const result = site?.compare(exchange, "/p");
      return result !== undefined && "deviations" in result ? result.deviations.length : -1;
    };
    return mistakes(5) > 0 && mistakes("a") === 0;
  },
  tools: ({ graph, described, place }: Input) => (place.request ? pack.tools!(graph, VERSION)?.characters !== pack.tools!(described, VERSION)?.characters : undefined),
} satisfies Partial<Record<keyof FormatPack, (input: Input) => unknown>>;
const MORE: Readonly<Record<string, (input: Input) => unknown>> = {
  "diff with descriptions": ({ graph, described }) => diffApis(graph, described, pack, { descriptions: true }).changes.some((c) => c.kind === "description-changed"),
};

/** These read credentials, references or the description as a whole, and no properties. */
const NO_PROPERTIES = ["access", "references", "links", "compliance", "recommended", "detect", "parse", "assemble", "version", "supports", "misspelledVersion", "types", "refOf", "refBeside", "alsoNames", "resolveName"];

/** What a feature doesn't find, and why that is right. */
const EXCEPT: Readonly<Record<string, readonly string[]>> = {
  // Only properties of the body itself or its items count, and with a `$dynamicRef` nobody can be sure
  attributes: ["a $dynamicRef", "an object in an object", "additionalProperties", "patternProperties"],
  // Nothing is made up for names that only have a pattern
  mock: ["patternProperties"],
  cases: ["patternProperties"],
};

async function missedBy(way: string, where: string): Promise<string[]> {
  const make = async (T: Record<string, unknown>) => {
    const spelling = spellings(T)[way] as Spelling;
    const place = places(spelling.schema)[where] as Place;
    return { place, value: spelling.value, ...(await load(place, spelling)) };
  };
  const first = await make(object("string"));
  const input: Input = { ...first, other: (await make(object("integer"))).graph, described: (await make(object("string", "The code of it"))).graph };
  const missed: string[] = [];
  for (const [name, finds] of Object.entries({ ...FINDS, ...MORE })) {
    const found = await finds(input);
    const isLeftOut = EXCEPT[name]?.includes(way) === true && !(name === "mock" && input.place.request);
    if (found !== undefined && found === isLeftOut) missed.push(isLeftOut ? `${name} finds it now: remove it from EXCEPT` : name);
  }
  return missed;
}

describe("a property, however it is written and wherever it is", () => {
  it("is looked for by every feature", () => {
    const functions = Object.entries(pack).flatMap(([name, value]) => (typeof value === "function" ? [name] : []));
    assert.deepEqual(functions.filter((name) => !(name in FINDS) && !NO_PROPERTIES.includes(name)), [], "add it to FINDS");
  });

  for (const way of Object.keys(spellings({}))) it(way, async () => assert.deepEqual([await missedBy(way, "a body"), await missedBy(way, "an answer")], [[], []]));
  for (const where of Object.keys(places({}))) it(`in ${where}`, async () => assert.deepEqual(await missedBy("directly", where), []));
});

/** Who says that a reference leads nowhere. Undefined where a feature doesn't look. */
const TELLS: Readonly<Record<string, (graph: ApiGraph, whole: ApiGraph, name: string) => boolean | undefined>> = {
  mock: (graph) => text(pack.mock!(graph, VERSION, { seed: 1, invalidStatus: 422 }).problems).includes("nowhere"),
  cases: (graph) => text(pack.cases!(graph, VERSION, 1).problems).includes("nowhere"),
  traffic: (graph) => text(pack.traffic!(graph, VERSION).problems).includes("nowhere"),
  names: (graph) => pack.names!(graph, VERSION).lost !== undefined,
  docs: (graph, _whole, name) => {
    if (name === "a link" || name === "a callback" || name === "an example") return undefined; // the docs don't show those
    const docs = pack.docs!(graph, VERSION);
    return /"lost"|leads nowhere/.test(text([docs.overview(), docs.operation(0)]));
  },
  tools: (graph, _whole, name) => (/answer|header|link|callback|example/.test(name) ? undefined : (pack.tools!(graph, VERSION)?.missing ?? 0) > 0),
  diff: (graph, whole, name) => (/link|example/.test(name) ? undefined : diffApis(whole, graph, pack).changes.some((c) => c.kind === "reference-lost")),
  "diff once it is repaired": (graph, whole) => diffApis(graph, whole, pack).changes.every((c) => c.class !== "breaking"),
};

describe("a reference that leads nowhere is told by every feature that looks there", () => {
  for (const [name, { lost, whole }] of Object.entries(lostPlaces))
    it(name, async () => {
      const [a, b] = [await load({ paths: lost }), await load({ paths: whole })];
      const { issues } = await check([{ id: "a", entry: URI }], { host: a.host, packs: [pack] });
      assert.ok(issues.some((i) => i.message.includes("#/components/x/Nope")), "check");
      assert.deepEqual(Object.entries(TELLS).flatMap(([feature, tells]) => (tells(a.graph, b.graph, name) === false ? [feature] : [])), []);
    });
});
