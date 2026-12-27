/** Where two descriptions have another content, however it is written and spread over files. */
import { encodePointer, type ApiGraph, type Entry, type Node, type ObjectNode, type PointerSegment, type Target } from "@apiward/engine";

const SHOWN = 20;
/** More than a description of 50 MB needs. References that lead in circles can make many more pairs. */
const MOST_STEPS = 20_000_000;
const MOST_HOPS = 100;

/** Why the two can't be compared. */
export class PlacesProblem extends Error {}

export interface Places {
  readonly count: number;
  /** JSON pointers. If references are followed, into the published description where it has the place. */
  readonly first: readonly string[];
}

interface Step { readonly key: PointerSegment; readonly up: Step | undefined }
interface Pair {
  readonly a: Node | undefined;
  readonly b: Node | undefined;
  readonly at: Step | undefined;
  /** How many references were followed to get here, without anything between them. */
  readonly hops: number;
}

/**
 * With `follow`, a reference is the same as what it leads to: whoever makes one file of several puts the content
 * where the reference was, or in the components. Without recursion: a published description can be nested as deeply as
 * somebody likes.
 */
export function differentPlaces(before: ApiGraph, after: ApiGraph, follow: boolean): Places {
  const first: string[] = [];
  let count = 0;
  const differs = (at: Step | undefined) => {
    if (++count <= SHOWN) first.push(encodePointer(pathOf(at)));
  };
  const left: Pair[] = [{ a: before.entry?.root, b: after.entry?.root, at: undefined, hops: 0 }];
  const seen = new Map<Node, Set<Node>>();
  /** What only the published one has in its components: it can come from another file. */
  const added: { readonly at: Step | undefined; readonly name: string }[] = [];
  const used = new Set<string>();
  const [followBefore, followAfter] = [follower(before), follower(after)];
  const goOn = (a: Node, b: Node, at: Step | undefined, hops: number) => {
    let known = seen.get(a);
    if (known === undefined) seen.set(a, (known = new Set()));
    if (known.has(b)) return;
    known.add(b);
    left.push({ a, b, at, hops });
  };

  let steps = 0;
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    if (++steps > MOST_STEPS) throw new PlacesProblem("their references lead in circles in too many ways");
    const { a, b, at, hops } = next;
    if (a === undefined || b === undefined) {
      const path = follow && a === undefined ? pathOf(at) : [];
      if (b?.kind === "object" && isGroup(path)) for (const [key, value] of entriesOf(b)) left.push({ a: undefined, b: value, at: { key, up: at }, hops: 0 });
      else if (isGroup(path.slice(0, -1))) added.push({ at, name: encodePointer(path) });
      else differs(at);
      continue;
    }
    if (follow && hops < MOST_HOPS) {
      const [x, y] = [followBefore(a), followAfter(b)];
      if (y !== undefined) used.add(encodePointer(y.target.pointer.slice(0, y.target.pointer[0] === "components" ? 3 : 2)));
      const there = y === undefined ? at : stepsOf(y.target.pointer);
      if (x !== undefined && y !== undefined && a.kind === b.kind) {
        // What is beside the reference, then what it leads to
        if (x.beside !== undefined && y.beside !== undefined) left.push({ a: x.beside, b: y.beside, at, hops: MOST_HOPS });
        goOn(x.target.node, y.target.node, there, hops + 1);
        continue;
      }
      if (x !== undefined) {
        const file = otherFile(b);
        if (file !== undefined) throw new PlacesProblem(`the published one refers to ${file}, which isn't fetched; publish it as one file`);
      }
      // Two different texts can both name something, such as in a discriminator. One of them alone is only a text
      if ((x !== undefined && a.kind === "object") || (y !== undefined && b.kind === "object")) {
        goOn(x?.whole ?? a, y?.whole ?? b, there, hops + 1);
        continue;
      }
    }
    if (a.kind === "object" && b.kind === "object") {
      const [x, y] = [entriesOf(a), entriesOf(b)];
      const keys = [...new Set([...x.keys(), ...y.keys()])].reverse();
      for (const key of keys) left.push({ a: x.get(key), b: y.get(key), at: { key, up: at }, hops: 0 });
    } else if (a.kind === "array" && b.kind === "array" && a.items.length === b.items.length) {
      for (let i = a.items.length - 1; i >= 0; i--) left.push({ a: a.items[i], b: b.items[i], at: { key: i, up: at }, hops: 0 });
    } else if (a.kind !== "scalar" || b.kind !== "scalar" || !Object.is(a.value, b.value) || (typeof a.value === "number" && numberOf(before, a) !== numberOf(after, b))) differs(at);
  }
  for (const { at, name } of added) if (!used.has(name)) differs(at);
  return { count, first };
}

function pathOf(at: Step | undefined): PointerSegment[] {
  const path: PointerSegment[] = [];
  for (let s = at; s !== undefined; s = s.up) path.push(s.key);
  return path.reverse();
}

const stepsOf = (path: readonly PointerSegment[]) => path.reduce<Step | undefined>((up, key) => ({ key, up }), undefined);

/** Whether definitions with a name are there, or groups of them. */
const isGroup = (path: readonly PointerSegment[]) => (path[0] === "components" ? path.length <= 2 : path.length === 1 && ["definitions", "parameters", "responses"].includes(path[0] as string));

/** With each of several entries that have the same name, such as two `extend type Query`. */
function entriesOf({ entries }: ObjectNode): Map<string, Node> {
  const out = new Map<string, Node>();
  const repeats = new Map<string, number>();
  for (const { key, value } of entries) {
    if (!out.has(key)) {
      out.set(key, value);
      continue;
    }
    const n = (repeats.get(key) ?? 1) + 1;
    repeats.set(key, n);
    out.set(`${key} (${n})`, value);
  }
  return out;
}

const refOf = (node: Node): string | undefined => {
  if (node.kind !== "object") return undefined;
  const ref = node.entries.find((e) => e.key === "$ref")?.value;
  return ref?.kind === "scalar" && typeof ref.value === "string" ? ref.value : undefined;
};

/** The file next to the published description that a reference names. */
const otherFile = (node: Node): string | undefined => {
  const file = refOf(node)?.replace(/#.*/s, "");
  return file === undefined || file === "" || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(file) ? undefined : file;
};

interface Followed {
  readonly target: Target;
  /** The entries beside the reference. Missing for a text. */
  readonly beside?: ObjectNode;
  /** What it leads to, with the entries beside the reference. The same node each time. */
  readonly whole: Node;
}

function follower(graph: ApiGraph): (node: Node) => Followed | undefined {
  const known = new Map<Node, Followed | undefined>();
  const targetOf = (node: Node): Target | undefined => {
    const text = node.kind === "scalar" ? node.value : refOf(node);
    const from = graph.documents.get(node.range.file);
    return from === undefined || typeof text !== "string" || text === "" ? undefined : graph.resolve(from, text, node);
  };
  /** Whether a reference leads to something in the end, and not only to other references. */
  const ends = (node: Node | undefined): boolean => {
    for (let hops = 0; node !== undefined && hops < MOST_HOPS; hops++) {
      if (refOf(node) === undefined) return true;
      node = targetOf(node)?.node;
    }
    return false;
  };
  const find = (node: Node): Followed | undefined => {
    const target = targetOf(node);
    if (target !== undefined && !ends(target.node)) return undefined;
    if (target === undefined || node.kind !== "object") return target && { target, whole: target.node };
    const beside: ObjectNode = { ...node, entries: node.entries.filter((e) => e.key !== "$ref") };
    const names = new Set(beside.entries.map((e) => e.key));
    const isMixed = names.size > 0 && target.node.kind === "object";
    const own = (entries: readonly Entry[]) => entries.filter((e) => !names.has(e.key));
    return { target, beside, whole: isMixed ? { ...target.node, entries: [...own((target.node as ObjectNode).entries), ...beside.entries] } as ObjectNode : target.node };
  };
  return (node) => {
    // Most texts name nothing, and there are many
    if (node.kind === "array" || (node.kind === "scalar" ? typeof node.value !== "string" || !/^[^\s#]*(?:#|\.(?:json|ya?ml)$)/i.test(node.value) : refOf(node) === undefined)) return undefined;
    if (!known.has(node)) known.set(node, find(node));
    return known.get(node);
  };
}

/** A number as it is written, without what makes no difference: `Number` rounds a large one. */
function numberOf(graph: ApiGraph, { range }: Node): string | undefined {
  const text = graph.documents.get(range.file)?.text.slice(range.start, range.end) ?? "";
  const [, sign = "", whole = "", rest = "", exponent = "0"] = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text) ?? [];
  // Written in another way, such as 0x10
  if (whole === "" && rest === "") return undefined;
  const digits = `${whole}${rest}`.replace(/^0+/, "");
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return end === 0 ? "0" : `${sign === "-" ? "-" : ""}${digits.slice(0, end)}e${Number(exponent) - rest.length + digits.length - end}`;
}
