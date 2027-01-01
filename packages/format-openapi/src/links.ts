/** From a reference to what it leads to, and from a definition to all that refer to it: for editors. */
import { at, get, getEntry, isString, keysTo, type ApiGraph, type Document, type Node, type PointerSegment, type Step, type Target } from "@apiward/engine";
import { dynamicTargets } from "./assemble.ts";
import { familyOf } from "./types.ts";
import { walkParts } from "./walk.ts";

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
  readonly from: { readonly pointer: readonly PointerSegment[]; readonly step: Step; readonly path: readonly PointerSegment[] };
}

export const pointerOf = ({ from }: Link): PointerSegment[] => [...from.pointer, ...keysTo(from.step), ...from.path];

/** What is there is data. */
const DATA = new Set(["example", "examples", "default", "const", "enum", "value"]);
/** What is in these has names that people chose. */
const NAMED = new Set(["properties", "patternProperties", "$defs", "definitions", "schemas", "responses", "parameters", "headers"]);

/** All of the files of an API, also in parts of them that it doesn't use. */
export function linksOf(graph: ApiGraph, version: string | undefined): Link[] {
  const family = version === undefined ? undefined : familyOf(version);
  if (version === undefined || family === undefined) return [];
  // Once, also when a part is used as several types
  const links = new Map<Node, Link>();
  const add = (start: Pick<Target, "doc" | "pointer">, step: Step, path: readonly PointerSegment[], ref: string, to: Target | undefined, several?: readonly Target[]) => {
    const entry = getEntry(at(step.node, path.slice(0, -1)), String(path.at(-1)));
    if (entry === undefined || links.has(entry.value)) return;
    const { start: from } = entry.keyRange;
    links.set(entry.value, { doc: start.doc, text: isString(entry.value) ? entry.value.range : entry.keyRange, range: { start: from, end: entry.value.range.end }, ref, from: { pointer: start.pointer, step, path }, ...(to !== undefined ? { to } : {}), ...(several !== undefined && several.length > 0 ? { several } : {}) });
  };
  walkParts(graph, family, version, {
    refer: (start, step, path, ref, to) => {
      const several = path[0] === "$dynamicRef" ? dynamicTargets(graph, start.doc, step.node)?.targets : undefined;
      add(start, step, path, ref, to ?? several?.[0], several);
    },
    part: (start, step, type) => {
      const { node } = step;
      const ref = type === "Link" ? get(node, "operationRef") : undefined;
      if (isString(ref)) add(start, step, ["operationRef"], ref.value, graph.resolve(start.doc, ref.value, node));
      if (type === "SecurityRequirement" && node.kind === "object") for (const { key } of node.entries) add(start, step, [key], key, schemeOf(graph, key));
    },
  });
  // What nothing uses yet has references too, and breaks like the others when a name changes
  for (const doc of graph.documents.values()) {
    const seen = new Set<Node>();
    const stack: Step[] = [{ node: doc.root, key: "" }];
    for (let step = stack.pop(); step !== undefined; step = stack.pop()) {
      const { node, key } = step;
      if (node.kind === "scalar" || seen.has(node)) continue;
      seen.add(node);
      if (node.kind === "array") {
        for (const [i, item] of node.items.entries()) stack.push({ node: item, key: i, up: step });
        continue;
      }
      const ref = get(node, "$ref");
      if (isString(ref) && !links.has(ref)) add({ doc, pointer: [] }, step, ["$ref"], ref.value, graph.resolve(doc, ref.value, node));
      for (const e of node.entries) if (!DATA.has(e.key) || NAMED.has(String(key))) stack.push({ node: e.value, key: e.key, up: step });
    }
  }
  return [...links.values()];
}

/** By its name, or from OpenAPI 3.2 also by its address. */
function schemeOf(graph: ApiGraph, name: string): Target | undefined {
  const { entry } = graph;
  if (entry === undefined) return undefined;
  for (const pointer of [["components", "securitySchemes", name], ["securityDefinitions", name]]) {
    const node = at(entry.root, pointer);
    if (node !== undefined) return { doc: entry, node, pointer };
  }
  return name.includes("/") ? graph.resolve(entry, name) : undefined;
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
  let best: { readonly to: Target; readonly size: number } | undefined;
  const seen = new Set<unknown>();
  const look = (to: Target) => {
    if (to.doc.uri !== uri || seen.has(to.node)) return;
    seen.add(to.node);
    const range = { start: Math.min(nameOf(to).start, to.node.range.start), end: to.node.range.end };
    const size = range.end - range.start;
    if (has(range, offset) && (best === undefined || size < best.size)) best = { to, size };
  };
  for (const { to, several } of links) {
    if (to !== undefined) look(to);
    if (several === undefined || seen.has(several)) continue;
    seen.add(several);
    several.forEach(look);
  }
  return best?.to;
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
