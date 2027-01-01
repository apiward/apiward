/** From a reference to what it leads to, and from a definition to all that refer to it: for editors. */
import type { Target } from "./format.ts";
import { at, get, getEntry, isString, type Document, type Entry, type Node, type PointerSegment } from "./model.ts";
import { keysTo, type Step } from "./trace.ts";

export interface Range {
  readonly start: number;
  readonly end: number;
}

/** A place that names another one: a `$ref`, a security requirement, the name of a GraphQL type and so on. */
export interface Link {
  readonly doc: Document;
  /** What it says. */
  readonly text: Range;
  /** From its key on. */
  readonly range: Range;
  readonly ref: string;
  /** Missing if it leads nowhere, or to a file that wasn't loaded. */
  readonly to?: Target;
  /** Why there is nowhere to go, unless it is just missing. */
  readonly problem?: string;
  /** All that a `$dynamicRef` can lead to. Many of them have the same list. */
  readonly several?: readonly Target[];
  /** Where it is, as steps: a pointer for each of thousands of deep ones would be large. */
  readonly from: { readonly step: Step; readonly path: readonly PointerSegment[] };
}

export const pointerOf = ({ from }: Link): PointerSegment[] => [...keysTo(from.step), ...from.path];

const has = (range: Range, offset: number) => offset >= range.start && offset <= range.end;

export function linkAt(links: readonly Link[], uri: string, offset: number): Link | undefined {
  return links.find((l) => l.doc.uri === uri && has(l.range, offset));
}

/** The name of a definition, or the start of what has none, such as a whole file. */
export function nameOf({ doc, node, pointer }: Target): Range {
  const key = pointer.length > 0 ? getEntry(at(doc.root, pointer.slice(0, -1)), String(pointer.at(-1)))?.keyRange : undefined;
  // What is in a list has its name inside, such as the extension of a GraphQL type
  const own = typeof pointer.at(-1) === "number" ? get(node, "name") : undefined;
  return key ?? (isString(own) ? own.range : undefined) ?? { start: node.range.start, end: node.range.start };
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
    if (nodes === undefined) around.set(doc, (nodes = nodesAround(doc.root, offset)));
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

/** How deep each node around an offset is. The lists of a GraphQL file overlap, as types and directives can take turns in it. */
function nodesAround(root: Node, offset: number): Map<Node, number> {
  const found = new Map<Node, number>([[root, 0]]);
  for (const [node, depth] of found) { // it grows
    const inside = node.kind === "array" ? node.items.filter((item) => has(item.range, offset)) : node.kind === "object" ? node.entries.filter((e) => isAround(e, offset)).map((e) => e.value) : [];
    for (const n of inside) if (!found.has(n)) found.set(n, depth + 1);
  }
  return found;
}

/** From its key on, or from what is before the key, as in `type Pet`. What an alias of YAML stands for is somewhere else. */
const isAround = ({ keyRange, value: { range } }: Entry, offset: number) =>
  has(keyRange, offset) || has({ start: range.end < keyRange.start ? keyRange.start : Math.min(keyRange.start, range.start), end: range.end }, offset);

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
