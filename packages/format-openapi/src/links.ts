/** From a reference to what it leads to, and from a definition to all that refer to it: for editors. */
import { at, get, getEntry, isString, keysTo, type ApiGraph, type Document, type Node, type PointerSegment, type Target } from "@apiward/engine";
import { familyOf } from "./types.ts";
import { walkParts } from "./walk.ts";

export interface Range {
  readonly start: number;
  readonly end: number;
}

/** A place that names another one: a `$ref` or `$dynamicRef`, a `mapping` or `defaultMapping` of a discriminator, or an `operationRef`. */
export interface Link {
  readonly doc: Document;
  /** Its text. */
  readonly node: Node;
  /** From its key on. */
  readonly range: Range;
  readonly pointer: readonly PointerSegment[];
  readonly ref: string;
  /** Missing if it leads nowhere, or to a file that wasn't loaded. */
  readonly to?: Target;
}

/** All of an API. What is in extensions and examples is data. */
export function linksOf(graph: ApiGraph, version: string | undefined): Link[] {
  const family = version === undefined ? undefined : familyOf(version);
  if (version === undefined || family === undefined) return [];
  // Once, also when a part is used as several types
  const links = new Map<Node, Link>();
  const add = (start: Target, holder: Node, before: readonly PointerSegment[], path: readonly PointerSegment[], ref: string, to: Target | undefined) => {
    const entry = getEntry(at(holder, path.slice(0, -1)), String(path.at(-1)));
    if (entry === undefined || links.has(entry.value)) return;
    links.set(entry.value, { doc: start.doc, node: entry.value, range: { start: entry.keyRange.start, end: entry.value.range.end }, pointer: [...start.pointer, ...before, ...path], ref, ...(to !== undefined ? { to } : {}) });
  };
  walkParts(graph, family, version, {
    refer: (start, step, path, ref, to) => add(start, step.node, keysTo(step), path, ref, to),
    part: (start, step, type) => {
      const ref = type === "Link" ? get(step.node, "operationRef") : undefined;
      if (isString(ref)) add(start, step.node, keysTo(step), ["operationRef"], ref.value, graph.resolve(start.doc, ref.value, step.node));
    },
  });
  return [...links.values()];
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

/** What the reference at this place leads to, or the innermost definition around it that something refers to. */
export function definitionAt(links: readonly Link[], uri: string, offset: number): Target | undefined {
  const link = linkAt(links, uri, offset);
  if (link !== undefined) return link.to;
  let best: { readonly to: Target; readonly size: number } | undefined;
  const seen = new Set<Node>();
  for (const { to } of links) {
    if (to === undefined || to.doc.uri !== uri || seen.has(to.node)) continue;
    seen.add(to.node);
    const range = { start: Math.min(nameOf(to).start, to.node.range.start), end: to.node.range.end };
    const size = range.end - range.start;
    if (has(range, offset) && (best === undefined || size < best.size)) best = { to, size };
  }
  return best?.to;
}

export const usesOf = (links: readonly Link[], target: Target): Link[] => links.filter((l) => l.to?.node === target.node);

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
