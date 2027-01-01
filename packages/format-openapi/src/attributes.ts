/** What the operations of an API have: parameters, fields, and the properties and headers of their bodies. For `require`. */
import type { AnswerAttributes, ApiGraph, BodyAttributes, OperationAttributes } from "@apiward/engine";
import { pathsIn } from "./mock/index.ts";
import { isObj, Places, step, text, type Obj, type Place } from "./mock/place.ts";
import type { Family } from "./types.ts";

/** Schemas in schemas, and how many are read for one body and for all of them: parts of circles are read again. */
const DEEPEST = 100;
const MOST_FOR_ONE = 2000;
const MOST_STEPS = 500_000;
/** Far more than any real API has. Paths can share operations, so a short file can have endlessly many. */
const MOST_OPERATIONS = 50_000;
/** Other forms of a body, such as an image, have no names. */
const HAS_NAMES = /[/+]json\b|^application\/(?:\*|xml|x-www-form-urlencoded|[\w.-]+\+xml)|^multipart\/|^\*\/\*|^text\/xml/i;
/** OpenAPI 3 ignores header parameters with these names. Where it says it instead. */
const IGNORED: ReadonlyMap<string, string> = new Map([["authorization", "access says which operations need credentials"], ["accept", "the media types of the answers say it"], ["content-type", "the media types of the request say it"]]);

/** `neither`: it can't have names, or only leads back to what asks. */
type Has = "yes" | "no" | "neither";

/** What could not be looked at. */
export function attributesOf(graph: ApiGraph, family: Family, visit: (operation: OperationAttributes) => void): readonly string[] {
  const places = new Places(graph, family);

  const problems = new Set<string>();

  /** By the name and the schema, which many can share. */
  const known = new Map<string, Map<unknown, Has>>();
  /** Schemas that are being read, with their depths: one can lead to itself. */
  const open = new Map<unknown, number>();
  /** The lowest depth that the last result still depends on. */
  let lowest = Infinity;
  let steps = 0;
  let left = MOST_STEPS;
  /** What nobody can read counts as there, so that only what is surely missing is reported. */
  const has = (schema: Place | undefined, name: string, depth: number): Has => {
    if (schema === undefined || !isObj(schema.value)) return schema?.value === false ? "neither" : "no";
    const { value } = schema;
    let found = known.get(name);
    if (found === undefined) known.set(name, (found = new Map()));
    const before = found.get(value);
    if (before !== undefined) return before;
    const at = open.get(value);
    if (at !== undefined) {
      lowest = Math.min(lowest, at);
      return "neither";
    }
    if (depth > DEEPEST || ++steps > Math.min(MOST_FOR_ONE, left)) {
      lowest = -1;
      problems.add("some schemas are too large to look for properties");
      return "yes";
    }
    const outer = lowest;
    lowest = Infinity;
    open.set(value, depth);
    const result = read(schema, value, name, depth + 1);
    open.delete(value);
    // Read from somewhere else, a part of a circle can have another result
    if (lowest >= depth) {
      found.set(value, result);
      lowest = Infinity;
    }
    lowest = Math.min(outer, lowest);
    return result;
  };
  const read = (schema: Place, value: Obj, name: string, depth: number): Has => {
    if (isObj(value["properties"]) && Object.hasOwn(value["properties"], name)) return "yes";
    const results: Has[] = [];
    if (typeof value["$ref"] === "string") {
      const to = places.resolve(schema.uri, value["$ref"], schema.pointer);
      results.push(to === undefined ? "yes" : has(to, name, depth));
    }
    const parts = (key: string) => (Array.isArray(value[key]) ? value[key].map((_, i) => has(step(step(schema, key) as Place, i), name, depth)) : []);
    results.push(...parts("allOf"));
    for (const key of ["oneOf", "anyOf"]) {
      // Each variant that can have names needs it
      const variants = parts(key).filter((v) => v !== "neither");
      if (variants.length > 0) results.push(variants.every((v) => v === "yes") ? "yes" : "no");
      else if (Array.isArray(value[key])) results.push("neither");
    }
    // A list: each of its items
    if (isObj(value["items"])) results.push(has(step(schema, "items"), name, depth));
    if (results.includes("yes")) return "yes";
    const types = [value["type"]].flat().filter((t) => typeof t === "string");
    if (types.length > 0 && !types.includes("object") && !types.includes("array")) return "neither";
    return value["properties"] === undefined && results.length > 0 && results.every((v) => v === "neither") ? "neither" : "no";
  };
  const hasProperty = (schema: Place | undefined, name: string): boolean => {
    left -= steps;
    steps = 0;
    lowest = Infinity;
    return has(schema, name, 0) === "yes";
  };

  const bodies = new Map<unknown, readonly (Place | undefined)[]>();
  /** The schemas of a request or an answer. Undefined where a form of it that can have names has none. */
  const schemasOf = (body: Place): readonly (Place | undefined)[] => {
    let found = bodies.get(body.value);
    if (found === undefined) {
      const own = step(body, "schema");
      found = family === "2.0" ? (own === undefined || text(own, "format") === "binary" ? [] : [own]) : places.entries(body, "content").flatMap(([type, media]) => (HAS_NAMES.test(type) ? [step(media, "schema")] : []));
      bodies.set(body.value, found);
    }
    return found;
  };
  const shared = new Map<unknown, BodyAttributes["property"]>();
  /** The same function for the same body. */
  const propertyOf = (body: Place): BodyAttributes["property"] => {
    const found = shared.get(body.value) ?? ((name: string) => schemasOf(body).every((schema) => hasProperty(schema, name)));
    shared.set(body.value, found);
    return found;
  };
  const nameOf = ({ uri, pointer }: Place, from: Place, key: string): { shared?: string } =>
    uri === from.uri && pointer.length >= from.pointer.length && from.pointer.every((s, i) => s === pointer[i]) ? {} : { shared: String(pointer.at(-1) ?? key) };

  interface Parameters {
    /** As `query page`; the case of a header doesn't matter. */
    readonly keys: ReadonlySet<string>;
    /** One of them is in a file that can't be read, so it can be any. */
    readonly isUnsure: boolean;
    /** Swagger 2.0 has the body here. */
    readonly body?: Place | undefined;
    readonly fields: ReadonlySet<string>;
  }
  const lists = new Map<unknown, Parameters>();
  /** Read once for each list: thousands of operations and paths can share it. */
  const parametersOf = (owner: Place): Parameters => {
    const list = isObj(owner.value) ? owner.value["parameters"] : undefined;
    let found = lists.get(list);
    if (found === undefined) {
      const all = places.list(owner, "parameters").map((place) => ({ place, where: text(place, "in") ?? "", name: text(place, "name") ?? "" }));
      found = {
        keys: new Set(all.map((p) => parameterKey(p.where, p.name))),
        isUnsure: Array.isArray(list) && all.length < list.length,
        body: all.find((p) => p.where === "body")?.place,
        fields: new Set(all.filter((p) => p.where === "formData").map((p) => p.name)),
      };
      lists.set(list, found);
    }
    return found;
  };

  const answers = new Map<unknown, readonly AnswerAttributes[]>();
  const answersOf = (operation: Place): readonly AnswerAttributes[] => {
    const key = isObj(operation.value) ? operation.value["responses"] : undefined;
    const before = answers.get(key);
    if (before !== undefined) return before;
    const found = places.entries(operation, "responses").map(([status, answer]): AnswerAttributes => {
      const headers = isObj(answer.value) && isObj(answer.value["headers"]) ? answer.value["headers"] : {};
      let names: ReadonlySet<string> | undefined;
      return {
        uri: answer.uri,
        pointer: answer.pointer,
        status,
        ...nameOf(answer, operation, status),
        property: propertyOf(answer),
        header: (name) => (names ??= new Set(Object.keys(headers).map((h) => h.toLowerCase()))).has(name.toLowerCase()),
      };
    });
    answers.set(key, found);
    return found;
  };

  const requestOf = (items: readonly Place[], operation: Place): BodyAttributes | undefined => {
    if (family !== "2.0") {
      const body = places.at(operation, "requestBody");
      return body === undefined ? undefined : { uri: body.uri, pointer: body.pointer, ...nameOf(body, operation, "requestBody"), property: propertyOf(body) };
    }
    const all = [operation, ...items].map(parametersOf);
    const body = all.find((p) => p.body !== undefined)?.body;
    if (body !== undefined) return { uri: body.uri, pointer: body.pointer, ...nameOf(body, operation, "body"), property: propertyOf(body) };
    if (all.every((p) => p.fields.size === 0)) return undefined;
    return { uri: operation.uri, pointer: operation.pointer, property: (name) => all.some((p) => p.isUnsure || p.fields.has(name)) };
  };

  let count = 0;
  let more = 0;
  for (const { path, items, operations } of pathsIn(places, family)) {
    if (count >= MOST_OPERATIONS) {
      more += operations.length;
      continue;
    }
    for (const [method, operation] of operations) {
      if (count >= MOST_OPERATIONS) more++;
      if (count++ >= MOST_OPERATIONS) continue;
      const { value } = operation;
      if (!isObj(value)) continue;
      const tags = value["tags"];
      visit({
        method,
        path,
        uri: operation.uri,
        pointer: operation.pointer,
        tags: tagsOf(tags),
        field: (name) => Object.hasOwn(value, name) && !isEmpty(value[name]),
        parameter: (where, name) => {
          const instead = where === "header" && family !== "2.0" ? IGNORED.get(name.toLowerCase()) : undefined;
          if (instead !== undefined) problems.add(`OpenAPI 3 ignores a header parameter called ${name}; ${instead}`);
          const key = parameterKey(where, name);
          return instead !== undefined || [operation, ...items].some((owner) => parametersOf(owner).isUnsure || parametersOf(owner).keys.has(key));
        },
        request: () => requestOf(items, operation),
        answers: () => answersOf(operation),
      });
    }
  }
  if (more > 0) problems.add(`the API is too large, so ${more.toLocaleString("en-US")} of its operations aren't looked at`);
  return [...problems];
}

const parameterKey = (where: string, name: string) => `${where} ${where === "header" ? name.toLowerCase() : name}`;
const isEmpty = (value: unknown) => value === null || (typeof value === "string" && value.trim() === "") || (Array.isArray(value) ? value.length === 0 : isObj(value) && Object.keys(value).length === 0);

const tagLists = new WeakMap<object, readonly string[]>();
const NO_TAGS: readonly string[] = [];
/** The same list for operations that share it. */
function tagsOf(tags: unknown): readonly string[] {
  if (!Array.isArray(tags)) return NO_TAGS;
  const found = tagLists.get(tags) ?? tags.filter((t) => typeof t === "string");
  tagLists.set(tags, found);
  return found;
}
