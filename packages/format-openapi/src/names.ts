/** The properties and parameters of an API with their types, for `apiward names`. */
import { encodePointer, get, isArray, isObject, isString, keysTo, type ApiGraph, type ApiNames, type Document, type NamedValue, type Node, type PointerSegment, type Step, type Target } from "@apiward/engine";
import { mappingTarget } from "./assemble.ts";
import { typesFor, type Family } from "./types.ts";

/** Variants in variants. Deeper ones count as anything. */
const DEEPEST = 50;
/** Of one schema. */
const MOST_TYPES = 20;
const LONGEST_FORMAT = 50;

export function namesOf(graph: ApiGraph, family: Family): ApiNames {
  if (graph.entry === undefined) return { names: [] };
  const { types, root } = typesFor(family);
  const known = new Map<Node, readonly string[] | undefined>();

  /** Undefined: anything. */
  const typesOf = (doc: Document, node: Node | undefined, depth = 0): readonly string[] | undefined => {
    if (!isObject(node) || depth > DEEPEST) return undefined;
    if (known.has(node)) return known.get(node);
    known.set(node, undefined); // it can lead to itself
    const found = read(doc, node, depth);
    const few = found === undefined || found.length > MOST_TYPES ? undefined : found;
    known.set(node, few);
    return few;
  };
  const read = (doc: Document, node: Node, depth: number): readonly string[] | undefined => {
    const format = get(node, "format");
    // The width of a number is no other meaning
    const withFormat = (type: string) => (type === "string" && isString(format) && format.value !== "" ? `string (${format.value.slice(0, LONGEST_FORMAT)})` : type === "file" && family === "2.0" ? "string (binary)" : type);
    const type = get(node, "type");
    const said = (isArray(type) ? type.items : type === undefined ? [] : [type]).flatMap((t) => (isString(t) ? [t.value] : []));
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

  const out = new Map<string, Omit<NamedValue, "count"> & { count: number }>();
  const add = (name: string, where: NamedValue["in"], start: Target, step: Step, schema: Node | undefined) => {
    const found = typesOf(start.doc, schema);
    if (found?.length === 0) return; // only null
    const key = JSON.stringify([where, name, found]);
    const before = out.get(key);
    if (before !== undefined) before.count++;
    else out.set(key, { name, in: where, ...(found !== undefined ? { types: found } : {}), count: 1, place: () => ({ uri: start.doc.uri, pointer: encodePointer([...start.pointer, ...keysTo(step)].map(short)) }) });
  };

  let lost: string | undefined;
  const seen = new Map<Node, Set<string>>();
  const starts: { readonly start: Target; readonly type: string }[] = [{ start: { doc: graph.entry, node: graph.entry.root, pointer: [] }, type: root }];
  // The list grows: what a reference leads to comes after the document that has it
  for (const { start, type: first } of starts) {
    const left: { readonly step: Step; readonly type: string }[] = [{ step: { node: start.node, key: "" }, type: first }];
    for (let next = left.pop(); next !== undefined; next = left.pop()) {
      const { step, type } = next;
      const { node } = step;
      const def = types[type];
      const before = seen.get(node) ?? new Set();
      if (def === undefined || before.has(type)) continue;
      seen.set(node, before.add(type));
      if (isArray(node) && def.items !== undefined) {
        for (let i = node.items.length - 1; i >= 0; i--) left.push({ step: { node: node.items[i] as Node, key: i, up: step }, type: def.items });
      }
      if (!isObject(node)) continue;
      // A property can have the name `$ref`
      const refer = (to: Target | undefined) => void (to !== undefined && starts.push({ start: to, type }));
      const ref = get(node, "$ref");
      if (isString(ref) && type !== "PropertyMap") {
        const target = graph.resolve(start.doc, ref.value, node);
        if (target === undefined) lost ??= ref.value;
        refer(target);
      }
      if (type === "Schema") {
        const dynamic = get(node, "$dynamicRef");
        if (isString(dynamic)) refer(graph.resolve(start.doc, dynamic.value, node));
        const discriminator = get(node, "discriminator");
        const mapping = get(discriminator, "mapping");
        for (const value of [...(isObject(mapping) ? mapping.entries.map((e) => e.value) : []), get(discriminator, "defaultMapping")]) refer(mappingTarget(graph, start.doc, value));
      }
      const name = get(node, "name");
      const place = get(node, "in");
      if (type === "Parameter" && isString(name) && isString(place) && (place.value === "query" || place.value === "path" || place.value === "formData")) {
        const content = get(node, "content");
        // 2.0 has the type in the parameter itself
        add(name.value, "parameter", start, step, family === "2.0" ? node : (get(node, "schema") ?? (isObject(content) ? get(content.entries[0]?.value, "schema") : undefined)));
      }
      for (let i = node.entries.length - 1; i >= 0; i--) {
        const e = node.entries[i] as (typeof node.entries)[number];
        const below: Step = { node: e.value, key: e.key, up: step };
        // Those of `patternProperties` are patterns
        if (type === "PropertyMap" && step.key === "properties") add(e.key, "property", start, below, e.value);
        const child = def.properties?.[e.key] ?? (def.keyPattern === undefined || def.keyPattern.test(e.key) ? def.additionalProperties : undefined);
        if (child !== undefined) left.push({ step: below, type: child });
      }
    }
  }
  return { names: [...out.values()], ...(lost !== undefined ? { lost } : {}) };
}

const typeOf = (node: Node): string => (node.kind !== "scalar" ? node.kind : node.value === null ? "null" : typeof node.value === "number" ? (Number.isInteger(node.value) ? "integer" : "number") : typeof node.value);
const unique = (types: readonly string[]) => [...new Set(types)].filter((t) => t !== "null").sort();
/** The types that fit two schemas at once. Undefined: anything. If nothing fits, another rule says so. */
function both(a: readonly string[] | undefined, b: readonly string[] | undefined): readonly string[] | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const found = a.flatMap((x) => b.flatMap((y) => (x === y || (x.startsWith("string") && y === "string") || (x === "integer" && y === "number") ? [x] : (y.startsWith("string") && x === "string") || (y === "integer" && x === "number") ? [y] : [])));
  return found.length > 0 ? unique(found) : a;
}
const LONGEST_KEY = 200;
const short = (key: PointerSegment): PointerSegment => (typeof key === "string" && key.length > LONGEST_KEY ? `${key.slice(0, LONGEST_KEY)}…` : key);
