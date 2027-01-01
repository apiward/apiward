/** The properties, parameters and headers of an API with their types, for `apiward dictionary`. */
import { get, isArray, isObject, isString, keysTo, type ApiGraph, type ApiNames, type Document, type NamedValue, type Node, type NamePlace, type Step, type Target } from "@apiward/engine";
import { isMappedFile, isUnchecked, splitRef } from "./assemble.ts";
import type { Family } from "./types.ts";
import { walkParts } from "./walk.ts";

/** Variants in variants. Deeper ones count as anything. */
const DEEPEST = 50;
/** Of one schema. */
const MOST_TYPES = 20;
/** Schemas that are read for one name, and for all of them: parts of cycles are read again. */
const MOST_FOR_ONE = 500;
const MOST_STEPS = 500_000;
const TYPES: ReadonlySet<string> = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const LONGEST_FORMAT = 50;
/** By the `in` of a parameter. */
export const placeOf = (where: string): NamePlace | undefined => (Object.hasOwn(PARAMETERS, where) ? PARAMETERS[where] : undefined);
const PARAMETERS: Readonly<Record<string, NamePlace>> = { query: "query", path: "path", formData: "form", header: "header", cookie: "cookie" };
/** OpenAPI 3 ignores these: other fields say what they have. */
export const SAID_ELSEWHERE: Readonly<Record<"request" | "answer", readonly string[]>> = { request: ["accept", "content-type", "authorization"], answer: ["content-type"] };

export function namesOf(graph: ApiGraph, family: Family, version: string): ApiNames {
  const known = new Map<Node, readonly string[] | undefined>();

  /** Schemas that are being read, with their depths: one can lead to itself. */
  const open = new Map<Node, number>();
  /** The lowest depth that the last result still depends on. */
  let lowest = Infinity;
  let steps = 0;
  let left = MOST_STEPS;
  /** Undefined: anything. */
  const typesOf = (doc: Document, node: Node | undefined, depth = 0): readonly string[] | undefined => {
    if (!isObject(node)) return undefined;
    if (known.has(node)) return known.get(node);
    if (depth === 0) {
      left -= steps;
      steps = 0;
      lowest = Infinity;
    }
    const at = open.get(node);
    if (at !== undefined || depth > DEEPEST || ++steps > Math.min(MOST_FOR_ONE, left)) {
      lowest = Math.min(lowest, at ?? 0);
      return undefined;
    }
    const outer = lowest;
    lowest = Infinity;
    open.set(node, depth);
    const found = read(doc, node, depth);
    open.delete(node);
    const few = found === undefined || found.length > MOST_TYPES ? undefined : found;
    // Read from somewhere else, a part of a cycle can have another result
    if (lowest >= depth) {
      known.set(node, few);
      lowest = Infinity;
    }
    lowest = Math.min(outer, lowest);
    return few;
  };
  const read = (doc: Document, node: Node, depth: number): readonly string[] | undefined => {
    const format = get(node, "format");
    // The width of a number is no other meaning
    const withFormat = (type: string) => (type === "string" && isString(format) && format.value !== "" ? `string (${format.value.slice(0, LONGEST_FORMAT)})` : type === "file" && family === "2.0" ? "string (binary)" : type);
    const type = get(node, "type");
    const said = (isArray(type) ? type.items : type === undefined ? [] : [type]).flatMap((t) => (isString(t) && (TYPES.has(t.value) || (t.value === "file" && family === "2.0")) ? [t.value] : []));
    // All of these count together
    let found: readonly string[] | undefined = said.length > 0 ? unique(said.map(withFormat)) : undefined;
    const ref = get(node, "$ref");
    const target = isString(ref) ? graph.resolve(doc, ref.value, node) : undefined;
    if (target !== undefined) found = both(typesOf(target.doc, target.node, depth + 1), found);
    const one = get(node, "const");
    const values = get(node, "enum");
    if (one !== undefined) found = both(found, unique([typeOf(one)]));
    else if (isArray(values)) found = both(found, unique(values.items.map(typeOf)));
    for (const key of ["oneOf", "anyOf"]) {
      const list = get(node, key);
      if (!isArray(list)) continue;
      const all = list.items.map((v) => typesOf(doc, v, depth + 1));
      if (all.every((t) => t !== undefined)) found = both(found, unique(all.flat()));
    }
    const parts = get(node, "allOf");
    if (isArray(parts)) for (const part of parts.items) found = both(found, typesOf(doc, part, depth + 1));
    return found ?? (get(node, "properties") !== undefined ? ["object"] : get(node, "items") !== undefined ? ["array"] : undefined);
  };

  const out = new Map<string, { readonly value: Omit<NamedValue, "count" | "place" | "about"> & { about?: string }; readonly places: { readonly start: Target; readonly step: Step }[] }>();
  const add = (name: string, where: NamePlace, start: Target, step: Step, schema: Node | undefined, described: Node | undefined, doc = start.doc) => {
    const said = get(described, "description");
    const about = isString(said) && said.value.trim() !== "" ? said.value : undefined;
    const found = typesOf(doc, schema);
    const key = JSON.stringify([where, name, found]);
    const before = out.get(key);
    if (before !== undefined) {
      before.places.push({ start, step });
      if (about !== undefined) before.value.about ??= about;
    } else out.set(key, { value: { name, in: where, ...(found !== undefined ? { types: found } : {}), ...(about !== undefined ? { about } : {}) }, places: [{ start, step }] });
  };

  /** Of a parameter or a header. 2.0 has the type in itself. */
  const schemaOf = (node: Node): Node | undefined => {
    const content = get(node, "content");
    return family === "2.0" ? node : (get(node, "schema") ?? (isObject(content) ? get(content.entries[0]?.value, "schema") : undefined));
  };
  /** What a header is in the end. Many can lead to the same one, so each step is only taken once. */
  const meant = new Map<Node, { readonly doc: Document; readonly node: Node }>();
  const referred = (doc: Document, node: Node): { readonly doc: Document; readonly node: Node } => {
    const passed = new Set<Node>();
    let found = { doc, node };
    while (!passed.has(found.node) && !meant.has(found.node)) {
      passed.add(found.node);
      const ref = get(found.node, "$ref");
      found = (isString(ref) ? graph.resolve(found.doc, ref.value, found.node) : undefined) ?? found;
    }
    const last = meant.get(found.node) ?? found;
    for (const one of passed) meant.set(one, last);
    return last;
  };

  let lost: string | undefined;
  let remote = 0;
  // Last, as most projects don't ask for them: reading their types must not leave too few steps for the others
  const later: (() => void)[] = [];
  walkParts(graph, family, version, {
    refer: (start, step, path, ref, to) => {
      if (to !== undefined) return;
      if (isUnchecked(graph, start.doc, splitRef(ref).uriPart, step.node)) remote++;
      // A mapping can have only the name of a schema
      else if (path[0] !== "discriminator" || isMappedFile(ref)) lost ??= ref;
    },
    part: (start, step, type) => {
      const { node } = step;
      if (!isObject(node)) return;
      // Those of `patternProperties` are patterns
      if (type === "PropertyMap" && step.key === "properties") for (const e of node.entries) add(e.key, "property", start, { node: e.value, key: e.key, up: step }, e.value, e.value);
      // Not from the map itself: it can also be that of `components`, where the names are for references
      const headers = type === "Response" || type === "Encoding" ? get(node, "headers") : undefined;
      if (isObject(headers)) {
        const up = { node: headers, key: "headers", up: step };
        for (const e of headers.entries) {
          if (family !== "2.0" && SAID_ELSEWHERE.answer.includes(e.key.toLowerCase())) continue;
          const header = referred(start.doc, e.value);
          later.push(() => add(e.key, "header", start, { node: e.value, key: e.key, up }, schemaOf(header.node), header.node, header.doc));
        }
      }
      if (type !== "Parameter") return;
      const [name, place] = [get(node, "name"), get(node, "in")];
      const where = isString(place) ? placeOf(place.value) : undefined;
      if (!isString(name) || where === undefined || (where === "header" && family !== "2.0" && SAID_ELSEWHERE.request.includes(name.value.toLowerCase()))) return;
      const addIt = () => add(name.value, where, start, step, schemaOf(node), node);
      if (where === "header" || where === "cookie") later.push(addIt);
      else addIt();
    },
  });
  for (const addIt of later) addIt();
  const names = [...out.values()].map(({ value, places }): NamedValue => ({
    ...value,
    count: places.length,
    place: (index) => {
      const { start, step } = places[index] as (typeof places)[number];
      return { uri: start.doc.uri, path: [...start.pointer, ...keysTo(step)] };
    },
  }));
  return { names, ...(lost !== undefined ? { lost } : {}), ...(remote > 0 ? { remote } : {}) };
}

const typeOf = (node: Node): string => (node.kind !== "scalar" ? node.kind : node.value === null ? "null" : typeof node.value === "number" ? (Number.isInteger(node.value) ? "integer" : "number") : typeof node.value);
const unique = (types: readonly string[]) => [...new Set(types)].filter((t) => t !== "null").sort();
/** The types that fit two schemas at once. Undefined: anything. If nothing fits, another rule says so. */
function both(a: readonly string[] | undefined, b: readonly string[] | undefined): readonly string[] | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const found = a.flatMap((x) => b.flatMap((y) => (x === y || (x.startsWith("string") && y === "string") || (x === "integer" && y === "number") ? [x] : (y.startsWith("string") && x === "string") || (y === "integer" && x === "number") ? [y] : [])));
  return found.length > 0 ? unique(found) : a;
}
