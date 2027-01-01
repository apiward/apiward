/** What the operations of an API have: parameters, fields, and the properties and headers of their bodies. For `require`. */
import type { AnswerAttributes, ApiGraph, BodyAttributes, OperationAttributes } from "@apiward/engine";
import { pathsIn } from "./mock/index.ts";
import { isObj, Places, step, text, type Place } from "./mock/place.ts";
import type { Family } from "./types.ts";

/** Schemas in schemas. What is deeper counts as found, as nobody can tell. */
const DEEPEST = 100;
/** Other forms of a body, such as an image, have no names. */
const HAS_NAMES = /[/+]json\b|^application\/(?:\*|xml|x-www-form-urlencoded)|^multipart\/|^\*\/\*|^text\/xml/i;

export function attributesOf(graph: ApiGraph, family: Family, visit: (operation: OperationAttributes) => void): void {
  const places = new Places(graph, family);

  /** By the name and the schema, which many can share. */
  const known = new Map<string, Map<unknown, boolean>>();
  const hasProperty = (schema: Place | undefined, name: string, depth = 0): boolean => {
    if (schema === undefined || !isObj(schema.value)) return false;
    if (depth > DEEPEST) return true;
    const found = known.get(name) ?? new Map<unknown, boolean>();
    known.set(name, found);
    const before = found.get(schema.value);
    if (before !== undefined) return before;
    const { value } = schema;
    // One that leads to itself adds nothing
    found.set(value, false);
    const has = (place: Place | undefined) => hasProperty(place, name, depth + 1);
    const parts = (key: string) => (Array.isArray(value[key]) ? value[key].map((_, i) => step(step(schema, key) as Place, i)) : []);
    const isThere =
      (isObj(value["properties"]) && Object.hasOwn(value["properties"], name)) ||
      (typeof value["$ref"] === "string" && has(places.resolve(schema.uri, value["$ref"], schema.pointer))) ||
      parts("allOf").some(has) ||
      ["oneOf", "anyOf"].some((key) => parts(key).length > 0 && parts(key).every(has)) ||
      // A list: each of its items
      (isObj(value["items"]) && has(step(schema, "items")));
    found.set(value, isThere);
    return isThere;
  };

  const bodies = new Map<unknown, readonly Place[]>();
  /** The schemas of a request or an answer. */
  const schemasOf = (body: Place): readonly Place[] => {
    let found = bodies.get(body.value);
    if (found === undefined) {
      const own = step(body, "schema");
      found = family === "2.0" ? (own === undefined || text(own, "format") === "binary" ? [] : [own]) : places.entries(body, "content").flatMap(([type, media]) => (HAS_NAMES.test(type) ? (step(media, "schema") ?? []) : []));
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

  const lists = new Map<unknown, ReadonlySet<string>>();
  /** As `query page`; the case of a header doesn't matter. */
  const parametersOf = (owner: Place): ReadonlySet<string> => {
    const list = isObj(owner.value) ? owner.value["parameters"] : undefined;
    const found = lists.get(list) ?? new Set(places.list(owner, "parameters").map((p) => parameterKey(text(p, "in") ?? "", text(p, "name") ?? "")));
    lists.set(list, found);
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
    const all = [...places.list(operation, "parameters"), ...items.flatMap((item) => places.list(item, "parameters"))];
    const body = all.find((p) => text(p, "in") === "body");
    if (body !== undefined) return { uri: body.uri, pointer: body.pointer, ...nameOf(body, operation, "body"), property: propertyOf(body) };
    const fields = new Set(all.filter((p) => text(p, "in") === "formData").map((p) => text(p, "name")));
    return fields.size === 0 ? undefined : { uri: operation.uri, pointer: operation.pointer, property: (name) => fields.has(name) };
  };

  for (const { path, items, operations } of pathsIn(places, family)) {
    for (const [method, operation] of operations) {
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
        parameter: (where, name) => [operation, ...items].some((owner) => parametersOf(owner).has(parameterKey(where, name))),
        request: () => requestOf(items, operation),
        answers: () => answersOf(operation),
      });
    }
  }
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
