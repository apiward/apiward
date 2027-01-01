/** From a reference to what it leads to, and from a definition to all that refer to it: for editors. */
import { at, get, getEntry, isString, keysTo, type ApiGraph, type Document, type NamePlace, type Node, type PointerSegment, type Step, type Target } from "@apiward/engine";
import { DATA, dynamicTargets, hasAnchors, mappingTarget, NAMES } from "./assemble.ts";
import { SAID_ELSEWHERE } from "./names.ts";
import { placeOf } from "./types.ts";

export interface Range {
  readonly start: number;
  readonly end: number;
}

/** A place that names another one: a `$ref` or `$dynamicRef`, a `mapping` or `defaultMapping` of a discriminator, an `operationRef`, or a security requirement. */
export interface Link {
  readonly doc: Document;
  /** What it says. */
  readonly text: Range;
  /** From its key on. */
  readonly range: Range;
  readonly ref: string;
  /** Missing if it leads nowhere, or to a file that wasn't loaded. */
  readonly to?: Target;
  /** All that a `$dynamicRef` can lead to. Many of them have the same list. */
  readonly several?: readonly Target[];
  /** Where it is, as steps: a pointer for each of thousands of deep ones would be large. */
  readonly from: { readonly step: Step; readonly path: readonly PointerSegment[] };
}

export const pointerOf = ({ from }: Link): PointerSegment[] => [...keysTo(from.step), ...from.path];

/** All in the files of an API, also in parts that it doesn't use yet: those break like the others when a name changes. */
export function linksOf(graph: ApiGraph, version: string | undefined): Link[] {
  const links: Link[] = [];
  const add = (doc: Document, step: Step, path: readonly PointerSegment[], ref: string, to: Target | undefined, several?: readonly Target[]) => {
    const entry = getEntry(at(step.node, path.slice(0, -1)), String(path.at(-1)));
    if (entry === undefined) return;
    links.push({ doc, text: isString(entry.value) ? entry.value.range : entry.keyRange, range: { start: entry.keyRange.start, end: entry.value.range.end }, ref, from: { step, path }, ...(to !== undefined ? { to } : {}), ...(several !== undefined && several.length > 0 ? { several } : {}) });
  };
  for (const doc of graph.documents.values()) {
    // YAML can have the same node at several places
    const seen = new Set<Node>();
    /** `names`: its keys are names and not words of the specification. */
    const stack: { readonly step: Step; readonly names: boolean }[] = [{ step: { node: doc.root, key: "" }, names: false }];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const { step, names } = next;
      const { node } = step;
      if (node.kind === "scalar" || seen.has(node)) continue;
      seen.add(node);
      if (node.kind === "array") {
        for (const [i, item] of node.items.entries()) stack.push({ step: { node: item, key: i, up: step }, names: false });
        continue;
      }
      if (!names) inObject(graph, version, doc, step, add);
      for (const { key, value } of node.entries) {
        const inside = { node: value, key, up: step };
        if (names || !DATA.has(key)) stack.push({ step: inside, names: !names && NAMES.has(key) });
        // Examples can be references, and what is in them is data
        else if (key === "examples" && value.kind === "object") {
          for (const e of value.entries) {
            const ref = get(e.value, "$ref");
            if (isString(ref)) add(doc, { node: e.value, key: e.key, up: inside }, ["$ref"], ref.value, graph.resolve(doc, ref.value, e.value));
          }
        }
      }
    }
  }
  return links;
}

function inObject(graph: ApiGraph, version: string | undefined, doc: Document, step: Step, add: (doc: Document, step: Step, path: readonly PointerSegment[], ref: string, to: Target | undefined, several?: readonly Target[]) => void): void {
  const { node } = step;
  for (const key of ["$ref", "operationRef"]) {
    const ref = get(node, key);
    if (isString(ref)) add(doc, step, [key], ref.value, graph.resolve(doc, ref.value, node));
  }
  const dynamic = version !== undefined && hasAnchors(version) ? get(node, "$dynamicRef") : undefined;
  if (isString(dynamic)) {
    const several = dynamicTargets(graph, doc, node)?.targets;
    add(doc, step, ["$dynamicRef"], dynamic.value, graph.resolve(doc, dynamic.value, node) ?? several?.[0], several);
  }
  const discriminator = get(node, "discriminator");
  const mapping = get(discriminator, "mapping");
  if (mapping?.kind === "object") for (const e of mapping.entries) if (isString(e.value)) add(doc, step, ["discriminator", "mapping", e.key], e.value.value, mappingTarget(graph, doc, e.value));
  const fallback = get(discriminator, "defaultMapping");
  if (isString(fallback)) add(doc, step, ["discriminator", "defaultMapping"], fallback.value, mappingTarget(graph, doc, fallback));
  const security = get(node, "security");
  if (security?.kind !== "array") return;
  for (const [i, item] of security.items.entries()) {
    if (item.kind !== "object") continue;
    const place = { node: item, key: i, up: { node: security, key: "security", up: step } };
    for (const { key } of item.entries) add(doc, place, [key], key, schemeOf(graph, doc, key));
  }
}

/** By its name, or from OpenAPI 3.2 also by its address. */
function schemeOf(graph: ApiGraph, from: Document, name: string): Target | undefined {
  const { entry } = graph;
  for (const pointer of [["components", "securitySchemes", name], ["securityDefinitions", name]]) {
    const node = at(entry?.root, pointer);
    if (entry !== undefined && node !== undefined) return { doc: entry, node, pointer };
  }
  return name.includes("/") ? graph.resolve(from, name) : undefined;
}

const has = (range: Range, offset: number) => offset >= range.start && offset <= range.end;

export function linkAt(links: readonly Link[], uri: string, offset: number): Link | undefined {
  return links.find((l) => l.doc.uri === uri && has(l.range, offset));
}

/** The name of a definition, or the start of what has none, such as a whole file. */
export function nameOf({ doc, node, pointer }: Target): Range {
  const key = pointer.length > 0 ? getEntry(at(doc.root, pointer.slice(0, -1)), String(pointer.at(-1)))?.keyRange : undefined;
  return key ?? { start: node.range.start, end: node.range.start };
}

/**
 * What the reference at this place leads to, or the innermost definition around it that something refers to.
 * The links can be those of several APIs that share files.
 */
export function definitionAt(links: readonly Link[], uri: string, offset: number): Target | undefined {
  const here = links.filter((l) => l.doc.uri === uri && has(l.range, offset));
  if (here.length > 0) return here.find((l) => l.to !== undefined)?.to;
  /** How deep each node around the place is. Each API has read the file for itself. */
  const around = new Map<Document, Map<Node, number>>();
  const depthOf = ({ doc, node }: Target) => {
    if (doc.uri !== uri) return undefined;
    let nodes = around.get(doc);
    if (nodes === undefined) around.set(doc, (nodes = new Map([doc.root, ...pathAt(doc.root, offset).map((p) => p.node)].map((n, i) => [n, i]))));
    return nodes.get(node);
  };
  let best: { readonly to: Target; readonly depth: number } | undefined;
  const look = (to: Target) => {
    const depth = depthOf(to);
    if (depth !== undefined && (best === undefined || depth > best.depth)) best = { to, depth };
  };
  const seen = new Set<readonly Target[]>();
  for (const { to, several } of links) {
    if (to !== undefined) look(to);
    if (several === undefined || seen.has(several)) continue;
    seen.add(several);
    several.forEach(look);
  }
  return best?.to;
}

/** What is around an offset, from the outside in, with the key of each. */
export function pathAt(root: Node, offset: number): { readonly key: PointerSegment; readonly node: Node }[] {
  const path: { readonly key: PointerSegment; readonly node: Node }[] = [];
  for (let node: Node | undefined = root; node !== undefined && node.kind !== "scalar"; node = path.at(-1)?.node) {
    if (node.kind === "array") {
      const key = node.items.findIndex((item) => has(item.range, offset));
      if (key === -1) break;
      path.push({ key, node: node.items[key] as Node });
    } else {
      // What an alias of YAML stands for is somewhere else
      const entry = node.entries.find((e) => has(e.keyRange, offset) || has({ start: e.keyRange.start, end: e.value.range.end }, offset));
      if (entry === undefined) break;
      path.push({ key: entry.key, node: entry.value });
    }
  }
  return path;
}

/** Each API has read a shared file for itself, so the place counts. */
export function usesOf(links: readonly Link[], { doc: { uri }, node: { range } }: Target): Link[] {
  const is = (to: Target) => to.node.range.start === range.start && to.node.range.end === range.end && to.doc.uri === uri;
  const known = new Map<readonly Target[], boolean>();
  return links.filter(({ to, several }) => {
    if (to !== undefined && is(to)) return true;
    if (several === undefined) return false;
    let found = known.get(several);
    if (found === undefined) known.set(several, (found = several.some(is)));
    return found;
  });
}

/** The `$ref` whose key or value is at this offset, wherever it is: also in a file that is only a part of an API. */
export function refAt(node: Node, offset: number): { readonly ref: string; readonly node: Node } | undefined {
  for (let inside: Node | undefined = node; inside !== undefined; ) {
    if (inside.kind === "scalar") return undefined;
    if (inside.kind === "array") {
      inside = inside.items.find((item) => has(item.range, offset));
      continue;
    }
    const entry = inside.entries.find((e) => offset >= e.keyRange.start && offset <= e.value.range.end);
    if (entry?.key === "$ref" && isString(entry.value)) return get(inside, "$ref") === entry.value ? { ref: entry.value.value, node: entry.value } : undefined;
    inside = entry?.value;
  }
  return undefined;
}

/** Counted from 0, as editors do. */
export function offsetAt(text: string, position: { readonly line: number; readonly character: number }): number {
  let offset = 0;
  for (let line = 0; line < position.line; line++) {
    const next = text.indexOf("\n", offset);
    if (next === -1) return text.length;
    offset = next + 1;
  }
  return offset + position.character;
}

/** The property, parameter or header whose name is at this offset. Also in a file that is only a part of an API.
 * Headers that OpenAPI 3 ignores are left out for 2.0 too, as such a file doesn't say which version it is for. */
export function namedAt(root: Node, offset: number): { readonly name: string; readonly in: NamePlace; readonly range: Range } | undefined {
  const path = pathAt(root, offset);
  const last = path.at(-1);
  if (last === undefined || typeof last.key !== "string") return undefined;
  /** The key of the map with the names that people chose, if this is one of them. */
  let map: string | undefined;
  for (const [i, { key }] of path.entries()) {
    const outer = map;
    map = undefined;
    if (typeof key !== "string" || outer !== undefined) continue;
    if (DATA.has(key) || key.startsWith("x-")) return undefined;
    if (NAMES.has(key) && i < path.length - 1) map = key;
    if (i === path.length - 2 && map !== undefined) {
      const range = getEntry(path[i]?.node, last.key)?.keyRange;
      // Those in `components` are for references, and so are those at the top of a file that isn't an answer
      const isUsed = i > 0 ? path[i - 1]?.key !== "components" : get(root, "description") !== undefined || get(root, "content") !== undefined;
      const place = map === "properties" ? "property" : map === "headers" && isUsed && !SAID_ELSEWHERE.answer.includes(last.key.toLowerCase()) ? "header" : undefined;
      return place !== undefined && range !== undefined && has(range, offset) ? { name: last.key, in: place, range } : undefined;
    }
  }
  const owner = path.length > 1 ? path.at(-2)?.node : root;
  const [name, where, type] = [last.node, get(owner, "in"), get(owner, "type")];
  // A security scheme with a key has a name and a place too
  if (last.key !== "name" || !isString(name) || !isString(where) || (isString(type) && type.value === "apiKey")) return undefined;
  const place = placeOf(where.value);
  if (place === undefined || (place === "header" && SAID_ELSEWHERE.request.includes(name.value.toLowerCase()))) return undefined;
  return { name: name.value, in: place, range: name.range };
}
