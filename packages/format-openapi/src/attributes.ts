/** What the operations of an API have: parameters, fields, and the properties and headers of their bodies. For `require`. */
import { compileSchema, parseJson, patternProblem, type AnswerAttributes, type ApiGraph, type BodyAttributes, type OperationAttributes, type OperationSource } from "@apiward/engine";
import { pathItemAt, pathsIn, type PathItem } from "./mock/index.ts";
import { isObj, Places, step, text, type Obj, type Place } from "./mock/place.ts";
import type { Family } from "./types.ts";

/** Schemas in schemas, and how many are read for one body and for all of them: parts of circles are read again. */
const DEEPEST = 100;
const MOST_FOR_ONE = 10_000;
const MOST_STEPS = 500_000;
/** Far more than any real API has. Paths can share operations, so a short file can have endlessly many. */
const MOST_OPERATIONS = 50_000;
const MOST_HOPS = 32;
/** Other forms of a body, such as an image, have no names. */
const HAS_NAMES = /[/+.-](?:x-)?(?:nd)?json(?:l(?:ines)?|-seq|-lines)?$|^application\/(?:\*|xml|x-www-form-urlencoded|[\w.-]+\+xml)$|^multipart\/|^\*\/\*$|^text\/xml$/i;
/** Without its parameters, such as the charset. */
const hasNames = (type: string) => HAS_NAMES.test((type.split(";", 1)[0] as string).trim());
/** These say nothing about the form: it can be a file too. */
const ANY_FORM = /^(?:\*|application)\/\*/;
/** OpenAPI 3 ignores header parameters with these names. Where it says it instead. */
const IGNORED: ReadonlyMap<string, string> = new Map([["authorization", "access says which operations need credentials"], ["accept", "the media types of the answers say it"], ["content-type", "the media types of the request say it"]]);

/** `neither`: it can't have names, or only leads back to what asks. */
type Has = "yes" | "no" | "neither";

/** A form of a body that can have names. Without a schema, nobody says that it has them. */
interface Form {
  readonly schema: Place | undefined;
  readonly isAny: boolean;
}

interface Found extends PathItem {
  readonly source: OperationSource;
  readonly path: string;
  /** More about it is in a file that can't be read. */
  readonly isPartly: boolean;
}

/** `problem` is called during `visit` for what the last question can't be answered for, and after it for the whole API. */
export function attributesOf(graph: ApiGraph, family: Family, visit: (operation: OperationAttributes) => void, problem: (text: string, path?: string, source?: OperationSource) => void, sources: ReadonlySet<OperationSource>): void {
  const places = new Places(graph, family);

  /** By the name and the schema, which many can share. */
  const known = new Map<string, Map<unknown, Has>>();
  /** Schemas that are being read, with their depths: one can lead to itself. */
  const open = new Map<unknown, number>();
  /** The lowest depth that the last result still depends on. */
  let lowest = Infinity;
  let steps = 0;
  let left = MOST_STEPS;
  const isOver = () => steps > Math.min(MOST_FOR_ONE, left);
  /** What nobody can read counts as there, so that only what is surely missing is reported. */
  const has = (schema: Place | undefined, name: string, depth: number): Has => {
    steps++;
    if (depth > DEEPEST || isOver()) {
      steps = Infinity;
      lowest = -1;
      return "yes";
    }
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
  const isOld = family === "2.0" || family === "3.0";
  const own = new WeakMap<object, Map<string, boolean>>();
  /** Looked at once for each name: thousands of schemas can share a long list, and one in a circle is read many times. */
  const names = (part: unknown, name: string, look: (part: object) => boolean): boolean => {
    if (typeof part !== "object" || part === null) return false;
    let found = own.get(part);
    if (found === undefined) own.set(part, (found = new Map()));
    let result = found.get(name);
    if (result === undefined) found.set(name, (result = look(part)));
    return result;
  };
  /** Without other schemas. */
  const namesItself = ({ properties, required, patternProperties }: Obj, name: string): boolean =>
    (isObj(properties) && Object.hasOwn(properties, name)) ||
    names(required, name, (list) => Array.isArray(list) && list.includes(name)) ||
    (!isOld && names(patternProperties, name, (patterns) => Object.keys(patterns).some((p) => canMatch(p, name))));
  /** Of several schemas: `yes` if one has it, or if all that can have names do. It looks at no more than it needs. */
  const among = (schemas: Iterable<Place | undefined>, name: string, depth: number, enough: "one" | "all"): Has => {
    let result: Has = "neither";
    for (const schema of schemas) {
      const one = has(schema, name, depth);
      if (isOver() || one === (enough === "one" ? "yes" : "no")) return one;
      if (one !== "neither") result = one;
    }
    return result;
  };
  const read = (schema: Place, value: Obj, name: string, depth: number): Has => {
    // Older versions ignore what is next to it
    if (isOld && typeof value["$ref"] === "string") {
      const to = places.resolve(schema.uri, value["$ref"], schema.pointer);
      return to === undefined ? "yes" : has(to, name, depth);
    }
    const types = [value["type"]].flat().filter((t) => typeof t === "string");
    const isEither = types.includes("object") && types.includes("array");
    const results: Has[] = namesItself(value, name) ? ["yes"] : [];
    if (results.length > 0 && !isEither) return "yes";
    // Where it leads depends on where somebody comes from
    if (typeof value["$dynamicRef"] === "string") return "yes";
    const below = function* (...keys: readonly string[]) {
      for (const key of keys) {
        const part = step(schema, key);
        if (Array.isArray(part?.value)) for (let i = 0; i < part.value.length; i++) yield step(part, i);
        else if (isObj(part?.value)) yield part;
      }
    };
    if (typeof value["$ref"] === "string") {
      const to = places.resolve(schema.uri, value["$ref"], schema.pointer);
      results.push(to === undefined ? "yes" : has(to, name, depth));
    }
    const ask = (enough: "one" | "all", ...keys: readonly string[]) => {
      if (!results.includes("yes") && keys.some((key) => value[key] !== undefined)) results.push(among(below(...keys), name, depth, enough));
    };
    ask("one", "allOf");
    // Each variant that can have names needs it
    ask("all", "oneOf");
    ask("all", "anyOf");
    // A list: each of its items
    if (isEither) {
      const inList = among(below("prefixItems", "items"), name, depth, "all");
      if (results.includes("yes") && inList !== "no") return "yes";
      if (inList === "no") return "no";
    } else ask("all", "prefixItems", "items");
    if (results.includes("yes")) return "yes";
    // Only sometimes there, so it isn't surely missing
    if (among(below("then", "else"), name, depth, "one") === "yes") return "yes";
    const dependent = step(schema, "dependentSchemas");
    if (isObj(dependent?.value)) for (const key in dependent.value) if (isOver() || has(step(dependent, key), name, depth) === "yes") return "yes";
    // Values, such as only null
    const values = Object.hasOwn(value, "const") ? [value["const"]] : Array.isArray(value["enum"]) ? value["enum"] : [];
    steps += values.length >> 6;
    if (values.length > 0 && values.every((v) => typeof v !== "object" || v === null)) return "neither";
    if (types.length > 0 && !types.includes("object") && !types.includes("array")) return "neither";
    return value["properties"] === undefined && results.length > 0 && results.every((v) => v === "neither") ? "neither" : "no";
  };
  /** Undefined if the schema is too large to say. */
  const hasProperty = ({ schema, isAny }: Form, name: string): boolean | undefined => {
    steps = 0;
    lowest = Infinity;
    const result = has(schema, name, 0);
    const wasOver = isOver();
    left -= Math.min(steps, MOST_FOR_ONE);
    return wasOver ? undefined : result === "yes" || (isAny && result === "neither");
  };

  const always = new WeakMap<object, Map<string, boolean>>();
  /** Whether a schema requires a property. Also if nobody can say. */
  const isAlwaysThere = (schema: Place | undefined, name: string): boolean => {
    if (schema === undefined || !isObj(schema.value)) return false;
    const before = always.get(schema.value) ?? new Map<string, boolean>();
    always.set(schema.value, before);
    const known = before.get(name);
    if (known !== undefined) return known;
    let most = MOST_FOR_ONE;
    const ask = (at: Place | undefined, depth: number): boolean => {
      if (at === undefined || --most < 0 || depth > DEEPEST) return true;
      if (!isObj(at.value)) return false;
      const { value } = at;
      if (names(value["required"], name, (list) => Array.isArray(list) && list.includes(name)) || typeof value["$dynamicRef"] === "string") return true;
      if (typeof value["$ref"] === "string" && ask(places.resolve(at.uri, value["$ref"], at.pointer), depth + 1)) return true;
      const parts = (key: string) => {
        const list = step(at, key);
        if (!Array.isArray(list?.value)) return [];
        most -= list.value.length;
        return most < 0 ? [undefined] : list.value.map((_, i) => step(list, i));
      };
      return parts("allOf").some((p) => ask(p, depth + 1)) || ["oneOf", "anyOf"].some((key) => parts(key).length > 0 && parts(key).every((p) => ask(p, depth + 1)));
    };
    const result = ask(schema, 0);
    before.set(name, result);
    return result;
  };

  const typeLists = new Map<unknown, boolean>();
  /** Swagger 2.0 has the media types at the operation, or for the whole API. Without any, it can be each form. */
  const canHaveNames = (operation: Place, key: "consumes" | "produces"): boolean => {
    if (family !== "2.0") return true;
    const list = (isObj(operation.value) ? operation.value[key] : undefined) ?? (isObj(places.root.value) ? places.root.value[key] : undefined);
    let found = typeLists.get(list);
    if (found === undefined) typeLists.set(list, (found = !Array.isArray(list) || list.length === 0 || list.some((type) => typeof type === "string" && hasNames(type))));
    return found;
  };
  const isBinary = (schema: Place | undefined) => text(places.at(schema) ?? { uri: "", pointer: [], value: {} }, "format") === "binary";
  const formsOf = (body: Place): readonly Form[] => {
    const own = step(body, "schema");
    if (family === "2.0") return own === undefined || isBinary(own) ? [] : [{ schema: own, isAny: false }];
    return places.entries(body, "content").flatMap(([type, media]) => {
      const schema = step(media, "schema") ?? (family === "3.2" ? step(media, "itemSchema") : undefined);
      const isAny = ANY_FORM.test(type);
      return hasNames(type) && !(isAny && isBinary(schema)) ? [{ schema, isAny }] : [];
    });
  };
  const shared = { named: new Map<unknown, BodyAttributes["property"]>(), other: new Map<unknown, BodyAttributes["property"]>() };
  /** The same function for the same body, which thousands of paths can share: it looks for each name once. */
  const propertyOf = (body: Place, isNamed: boolean): BodyAttributes["property"] => {
    const all = isNamed ? shared.named : shared.other;
    let found = all.get(body.value);
    if (found === undefined) {
      let forms: readonly Form[] | undefined;
      const results = new Map<string, boolean | undefined>();
      found = (name) => {
        if (!results.has(name)) {
          let result: boolean | undefined = true;
          for (const form of (forms ??= isNamed ? formsOf(body) : [])) {
            result = hasProperty(form, name);
            if (result !== true) break;
          }
          results.set(name, result);
        }
        const result = results.get(name);
        if (result === undefined) problem("some schemas are too large to look for properties");
        return result !== false;
      };
      all.set(body.value, found);
    }
    return found;
  };
  const nameOf = ({ uri, pointer }: Place, from: Place, key: string): { shared?: string } =>
    uri === from.uri && pointer.length >= from.pointer.length && from.pointer.every((s, i) => s === pointer[i]) ? {} : { shared: String(pointer.at(-1) ?? key) };

  interface Parameters {
    /** As `query page`, and whether it is required; the case of a header doesn't matter. */
    readonly keys: ReadonlyMap<string, boolean>;
    /** One of them is in a file that can't be read, so it can be any. */
    readonly isUnsure: boolean;
    /** Swagger 2.0 has the body here. */
    readonly body?: Place | undefined;
    readonly fields: ReadonlySet<string>;
    /** OpenAPI 3.2 can describe the whole query as one. */
    readonly query?: Place | undefined;
  }
  const lists = new Map<unknown, Parameters>();
  /** Read once for each list: thousands of operations and paths can share it. */
  const parametersOf = (owner: Place): Parameters => {
    const list = isObj(owner.value) ? owner.value["parameters"] : undefined;
    let found = lists.get(list);
    if (found === undefined) {
      const all = places.list(owner, "parameters").map((place) => ({ place, where: text(place, "in") ?? "", name: text(place, "name") ?? "" }));
      found = {
        keys: new Map(all.map((p) => [parameterKey(p.where, p.name), p.where === "path" || (isObj(p.place.value) && p.place.value["required"] === true)])),
        isUnsure: Array.isArray(list) && all.length < list.length,
        body: all.find((p) => p.where === "body")?.place,
        fields: new Set(all.filter((p) => p.where === "formData").map((p) => p.name)),
        query: all.find((p) => p.where === "querystring")?.place,
      };
      lists.set(list, found);
    }
    return found;
  };

  /** Whether more about a path is in a file that can't be read. One reference can lead to the next. */
  const isPartly = (item: Place | undefined): boolean => {
    for (let at = item, hops = 0; at !== undefined && hops < MOST_HOPS; hops++) {
      const ref = isObj(at.value) ? at.value["$ref"] : undefined;
      if (typeof ref !== "string") return false;
      const next = places.resolve(at.uri, ref, at.pointer);
      if (next === undefined) return true;
      at = next;
    }
    return false;
  };

  const answers = { named: new Map<unknown, readonly AnswerAttributes[]>(), other: new Map<unknown, readonly AnswerAttributes[]>() };
  const answersOf = (operation: Place): readonly AnswerAttributes[] => {
    const key = isObj(operation.value) ? operation.value["responses"] : undefined;
    const isNamed = canHaveNames(operation, "produces");
    const all = isNamed ? answers.named : answers.other;
    const before = all.get(key);
    if (before !== undefined) return before;
    const found = places.entries(operation, "responses").map(([status, answer]): AnswerAttributes => {
      const headers = isObj(answer.value) && isObj(answer.value["headers"]) ? answer.value["headers"] : {};
      let names: ReadonlySet<string> | undefined;
      return {
        uri: answer.uri,
        pointer: answer.pointer,
        status,
        ...nameOf(answer, operation, status),
        property: propertyOf(answer, isNamed),
        header: (name) => (names ??= new Set(Object.keys(headers).map((h) => h.toLowerCase()))).has(name.toLowerCase()),
      };
    });
    all.set(key, found);
    return found;
  };

  const requestOf = (items: readonly Place[], operation: Place, isUnsure: boolean): BodyAttributes | undefined => {
    if (family !== "2.0") {
      const body = places.at(operation, "requestBody");
      return body === undefined ? undefined : { uri: body.uri, pointer: body.pointer, ...nameOf(body, operation, "requestBody"), property: propertyOf(body, true) };
    }
    const all = [operation, ...items].map(parametersOf);
    const body = all.find((p) => p.body !== undefined)?.body;
    if (body !== undefined) return { uri: body.uri, pointer: body.pointer, ...nameOf(body, operation, "body"), property: propertyOf(body, canHaveNames(operation, "consumes")) };
    if (all.every((p) => p.fields.size === 0)) return undefined;
    return { uri: operation.uri, pointer: operation.pointer, property: (name) => isUnsure || all.some((p) => p.isUnsure || p.fields.has(name)) };
  };

  const all: Found[] = [];
  const unread: Readonly<Record<OperationSource, string>> = { paths: "the $ref of some paths can't be read", webhooks: "the $ref of some webhooks can't be read", callbacks: "the $ref of some callbacks can't be read" };
  for (const source of ["paths", "webhooks"] as const) {
    if (source === "webhooks" && family !== "3.1" && family !== "3.2") continue;
    // Operations of both can have callbacks
    if (!sources.has(source) && !sources.has("callbacks")) continue;
    const partly = new Set<string>();
    const map = places.at(places.root, source);
    if (isObj(map?.value)) {
      for (const path in map.value) {
        if ((source === "paths" && !path.startsWith("/")) || !isPartly(step(map, path))) continue;
        partly.add(path);
        if (sources.has(source)) problem(unread[source], path, source);
        // It can have callbacks with any name
        if (sources.has("callbacks")) problem(unread[source], undefined, "callbacks");
      }
    }
    for (const found of pathsIn(places, family, source)) all.push({ ...found, source, isPartly: partly.has(found.path) });
  }
  if (sources.has("callbacks") && family !== "2.0") addCallbacks();
  /** Each once for each of its names, also if thousands of operations share it. Callbacks can have callbacks, thousands deep. */
  function addCallbacks(): void {
    const known = new Map<Place, PathItem>();
    const done = new Set<unknown>();
    const names = new Map<unknown, Set<string>>();
    let count = 0;
    const isNew = (value: unknown) => typeof value === "object" && value !== null && !done.has(value) && done.add(value) !== undefined;
    for (const { operations } of all) { // `all` grows
      if (!isNew(operations)) continue; // thousands of paths can share very many
      for (const [, operation] of operations) {
        const map = isNew(operation.value) ? places.at(operation, "callbacks") : undefined;
        if (!isObj(map?.value) || !isNew(map.value)) continue;
        for (const name in map.value) {
          const callback = places.at(map, name);
          if (callback === undefined) problem(unread.callbacks, name, "callbacks");
          if (!isObj(callback?.value)) continue;
          const before = names.get(callback.value) ?? new Set<string>();
          if (before.has(name)) continue;
          names.set(callback.value, before.add(name));
          for (const url in callback.value) {
            const item = url.startsWith("x-") ? undefined : step(callback, url);
            if (item === undefined) continue;
            if (++count > MOST_OPERATIONS) return problem("the API has too many callbacks, so some aren't looked at", undefined, "callbacks");
            const found = pathItemAt(places, item, family, known);
            const isPart = isPartly(item);
            if (isPart) problem(unread.callbacks, name, "callbacks");
            if (found !== undefined) all.push({ ...found, source: "callbacks", path: name, isPartly: isPart });
          }
        }
      }
    }
  }
  const wanted = all.filter((p) => sources.has(p.source));
  /** What several paths lead to. */
  const once = new Set<unknown>();
  const several = new Set<unknown>();
  let seen = 0;
  for (const { operations } of wanted) {
    for (const [, { value }] of operations) {
      if (seen++ >= MOST_OPERATIONS) break;
      (once.has(value) ? several : once).add(value);
    }
  }
  let count = 0;
  let more = 0;
  for (const { source, path, items, operations, isPartly: isUnsure } of wanted) {
    if (count >= MOST_OPERATIONS) {
      more += operations.length;
      continue;
    }
    for (const [method, operation] of operations) {
      if (count >= MOST_OPERATIONS) more++;
      if (count++ >= MOST_OPERATIONS) continue;
      const { value } = operation;
      if (!isObj(value)) continue;
      visit({
        source,
        method,
        path,
        // Callbacks have no place of their own in the description
        isShared: source !== "callbacks" && several.has(value),
        ...(source === "callbacks" ? { same: value } : {}),
        uri: operation.uri,
        pointer: operation.pointer,
        tags: tagsOf(value["tags"]),
        field: (name) => hasField(value, name),
        parameter: (where, name) => {
          const instead = where === "header" && family !== "2.0" ? IGNORED.get(name.toLowerCase()) : undefined;
          if (instead !== undefined) problem(`OpenAPI 3 ignores a header parameter called ${name}; ${instead}`);
          const key = parameterKey(where, name);
          if (instead !== undefined) return "required";
          const all = [operation, ...items].map(parametersOf);
          // The operation's own counts before that of its path
          for (const p of all) {
            const isRequired = p.keys.get(key);
            if (isRequired !== undefined) return isRequired ? "required" : "optional";
            if (p.isUnsure) return "required";
          }
          if (isUnsure) return "required";
          const query = where === "query" ? all.find((p) => p.query !== undefined)?.query : undefined;
          if (query === undefined || !propertyOf(query, true)(name)) return "missing";
          return isObj(query.value) && query.value["required"] === true && formsOf(query).every(({ schema }) => isAlwaysThere(schema, name)) ? "required" : "optional";
        },
        request: () => requestOf(items, operation, isUnsure),
        statuses: () => (isObj(value["responses"]) ? Object.keys(value["responses"]) : []),
        answers: () => answersOf(operation),
      });
    }
  }
  if (more > 0) problem(`the API is too large, so ${more.toLocaleString("en-US")} of its operations aren't looked at`);
}

const parameterKey = (where: string, name: string) => `${where} ${where === "header" ? name.toLowerCase() : name}`;
/** Also if nobody can read the pattern. */
const canMatch = (pattern: string, name: string): boolean => {
  const { doc } = parseJson(JSON.stringify(name), "mem:///name.json");
  return doc === undefined || patternProblem(pattern) !== undefined || compileSchema({ pattern }, { dialect: "2020-12", baseUri: "urn:apiward:name" }).isValid(doc.root);
};

const fields = new WeakMap<object, Map<string, boolean>>();
/** Looked at once for each operation: thousands of paths can share one, and a field can be long. */
function hasField(operation: Obj, name: string): boolean {
  let known = fields.get(operation);
  if (known === undefined) fields.set(operation, (known = new Map()));
  let found = known.get(name);
  if (found === undefined) known.set(name, (found = Object.hasOwn(operation, name) && !isEmpty(operation[name])));
  return found;
}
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
