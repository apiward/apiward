/** Where two descriptions have another content, however it is written and spread over files. */
import { at as nodeAt, encodePointer, get, type ApiGraph, type Node, type ObjectNode, type PointerSegment, type Range, type ScalarNode, type Target } from "@apiward/engine";

const SHOWN = 20;
/** More than a description of 50 MB needs. References that lead in circles can make many more pairs. */
const MOST_STEPS = 20_000_000;
/** Pairs that references bring together. With the same content, most nodes meet only one other. */
const ENOUGH_PAIRS = 100_000;
const MOST_PER_NODE = 4;
const MOST_HOPS = 100;

const CIRCLES = "their references lead in circles in too many ways";

/** Why the two can't be compared. */
export class PlacesProblem extends Error {}

export interface Places {
  readonly count: number;
  /** JSON pointers. If references are followed, into the published description where it has the place. */
  readonly first: readonly string[];
  /** What was asked to be left out. */
  readonly ignored: readonly Ignored[];
}

export interface Ignored {
  readonly pointer: string;
  /** Missing if neither description has it. */
  readonly differs?: boolean;
}

interface Step { readonly key: PointerSegment; readonly up: Step | undefined; readonly depth: number }
const below = (up: Step | undefined, key: PointerSegment): Step => ({ key, up, depth: (up?.depth ?? 0) + 1 });
interface Pair {
  readonly a: Node | undefined;
  readonly b: Node | undefined;
  readonly at: Step | undefined;
  /** How many references were followed to get here, without anything between them. */
  readonly hops: number;
  /** The pointer that says to leave this out. */
  readonly ignored: string | undefined;
}

/**
 * With `follow`, a reference is the same as what it leads to: whoever makes one file of several puts the content
 * where the reference was, or in the components. Without recursion: a published description can be nested as deeply as
 * somebody likes. Places below the pointers in `ignore` don't count.
 */
export function differentPlaces(before: ApiGraph, after: ApiGraph, follow: boolean, ignore: readonly string[] = []): Places {
  const first: string[] = [];
  let count = 0;
  const reported = new Set<Node>();
  const pointers = new Set(ignore);
  const depths = new Set(ignore.map((p) => p.split("/").length - 1));
  const ignoredBelow = (path: readonly PointerSegment[]) => [...depths].map((n) => encodePointer(path.slice(0, n))).find((p) => pointers.has(p));
  /** Whether what is left out differs, for each pointer that was found. */
  const leftOut = new Map<string, boolean>();
  const differs = (at: Step | undefined, node: Node | undefined, ignored: string | undefined) => {
    if (ignored !== undefined) {
      leftOut.set(ignored, true);
      return;
    }
    // Several references can lead to the same place. Without following them, it is another place that YAML has an alias for
    if (follow && node !== undefined) {
      if (reported.has(node)) return;
      reported.add(node);
    }
    if (++count <= SHOWN) first.push(encodePointer(pathOf(at)));
  };
  const left: Pair[] = [{ a: before.entry?.root, b: after.entry?.root, at: undefined, hops: 0, ignored: undefined }];
  const seen = new Map<Node, Set<Node>>();
  /** What was only seen where it doesn't count can still count somewhere else. */
  const seenIgnored = new Map<Node, Set<Node>>();
  const met = new Set<Node>();
  /** What only the published one has in its components: it can come from another file. */
  const added: { readonly at: Step | undefined; readonly node: Node | undefined; readonly name: string; readonly ignored: string | undefined }[] = [];
  const used = new Set<string>();
  const [followBefore, followAfter] = [follower(before), follower(after)];
  const use = ({ pointer }: Target) => used.add(encodePointer(pointer.slice(0, pointer[0] === "components" ? 3 : 2)));
  let pairs = 0;
  const goOn = (a: Node, b: Node, at: Step | undefined, hops: number, before: string | undefined) => {
    const ignored = before ?? ignoredBelow(pathOf(at));
    const all = ignored === undefined ? seen : seenIgnored;
    let known = all.get(a);
    if (known === undefined) all.set(a, (known = new Set()));
    if (known.has(b)) return;
    known.add(b);
    met.add(b);
    if (++pairs > ENOUGH_PAIRS && pairs > MOST_PER_NODE * Math.max(seen.size, seenIgnored.size, met.size)) throw new PlacesProblem(CIRCLES);
    left.push({ a, b, at, hops, ignored });
  };

  // `R` is a value of an enum there, and `"R"` isn't
  const isGraphql = before.roots !== undefined;
  /** Variants with another name, if the name is what clients send: a discriminator without a mapping for them. */
  const renamed = (a: ObjectNode, b: ObjectNode): PointerSegment[][] => {
    if (get(a, "discriminator") === undefined) return [];
    return ["oneOf", "anyOf"].flatMap((key) => {
      const [x, y] = [impliedNames(a, key, followBefore), impliedNames(b, key, followAfter)];
      return x.length !== y.length ? [] : x.flatMap((name, i) => (name === y[i] ? [] : [[key, i]]));
    });
  };

  let steps = 0;
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    if (++steps > MOST_STEPS) throw new PlacesProblem(CIRCLES);
    const { a, b, at, hops } = next;
    const pointer = depths.has(at?.depth ?? 0) ? encodePointer(pathOf(at)) : undefined;
    const isNamed = pointer !== undefined && pointers.has(pointer);
    if (isNamed && !leftOut.has(pointer)) leftOut.set(pointer, false);
    const ignored = next.ignored ?? (isNamed ? pointer : undefined);
    if (a === undefined || b === undefined) {
      const path = follow && a === undefined && (at?.depth ?? 0) <= 3 ? pathOf(at) : [];
      if (b?.kind === "object" && isGroup(path)) for (const [key, value] of entriesOf(after, b)) left.push({ a: undefined, b: value, at: below(at, key), hops: 0, ignored });
      else if (isGroup(path.slice(0, -1))) added.push({ at, node: b, name: encodePointer(path), ignored });
      else differs(at, b ?? a, ignored);
      continue;
    }
    if (follow && hops < MOST_HOPS) {
      const [x, y] = [followBefore(a), followAfter(b)];
      if (x !== undefined && y !== undefined && a.kind === b.kind) {
        use(y.target);
        // What is beside a reference can also be beside another one that it leads to
        const isBare = !x.isMixed && !y.isMixed;
        goOn(x.whole, y.whole, isBare ? stepsOf(y.target.pointer) : at, hops + 1, ignored);
        continue;
      }
      if (a.kind === "scalar" && at?.up?.key === "mapping" && at.up.up?.key === "discriminator") {
        if (x === undefined && typeof a.value === "string" && /^(?![a-z][a-z\d+.-]*:)[^#]+\.(?:json|ya?ml)(?:#|$)/i.test(a.value)) throw new PlacesProblem(`the reviewed one names ${a.value} only in a discriminator, so that file isn't read`);
        // The same text, but only one leads somewhere
        if (x !== undefined && y === undefined) {
          differs(at, b, ignored);
          continue;
        }
      }
      if (x !== undefined) {
        const file = otherFile(b);
        if (file !== undefined) throw new PlacesProblem(`the published one refers to ${file}, which isn't fetched; publish it as one file`);
      }
      // Two different texts can both name something, such as in a discriminator. One of them alone is only a text
      if ((x !== undefined && a.kind === "object") || (y !== undefined && b.kind === "object")) {
        const [found, there] = [a.kind === "object" ? x : undefined, b.kind === "object" ? y : undefined];
        if (there !== undefined) use(there.target);
        goOn(found?.whole ?? a, there?.whole ?? b, there === undefined || there.isMixed ? at : stepsOf(there.target.pointer), hops + 1, ignored);
        continue;
      }
    }
    if (a.kind === "object" && b.kind === "object") {
      if (follow) {
        for (const place of renamed(a, b)) {
          const path = [...pathOf(at), ...place];
          differs(stepsOf(path), nodeAt(b, place), ignored ?? ignoredBelow(path));
        }
      }
      const [x, y] = [entriesOf(before, a), entriesOf(after, b)];
      const keys = [...new Set([...x.keys(), ...y.keys()])].reverse();
      for (const key of keys) left.push({ a: x.get(key), b: y.get(key), at: below(at, key), hops: 0, ignored });
    } else if (a.kind === "array" && b.kind === "array" && a.items.length === b.items.length) {
      for (let i = a.items.length - 1; i >= 0; i--) left.push({ a: a.items[i], b: b.items[i], at: below(at, i), hops: 0, ignored });
    } else if (a.kind !== "scalar" || b.kind !== "scalar" || !Object.is(a.value, b.value) || !isSameNumber(numberOf(before, a), numberOf(after, b)) || (isGraphql && (a.style === "plain") !== (b.style === "plain"))) differs(at, b, ignored);
  }
  for (const { at, node, name, ignored } of added) if (!used.has(name)) differs(at, node, ignored);
  const ignored = [...pointers].map((pointer) => ({ pointer, ...(leftOut.has(pointer) ? { differs: leftOut.get(pointer) as boolean } : {}) }));
  return { count, first, ignored };
}

function pathOf(at: Step | undefined): PointerSegment[] {
  const path: PointerSegment[] = [];
  for (let s = at; s !== undefined; s = s.up) path.push(s.key);
  return path.reverse();
}

const stepsOf = (path: readonly PointerSegment[]) => path.reduce<Step | undefined>(below, undefined);

/** Whether definitions with a name are there, or groups of them. */
const isGroup = (path: readonly PointerSegment[]) => (path[0] === "components" ? path.length <= 2 : path.length === 1 && ["definitions", "parameters", "responses"].includes(path[0] as string));

/** With each of several entries that have the same name, such as two `extend type Query`, and with what YAML merges into it. */
function entriesOf(graph: ApiGraph, node: ObjectNode): Map<string, Node> {
  const out = new Map<string, Node>();
  const repeats = new Map<string, number>();
  const left = [node];
  // The nearest one counts, then the first one
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const merged: ObjectNode[] = [];
    for (const { key, keyRange, value } of next.entries) {
      if (key === "<<" && isMerge(graph, keyRange, value)) merged.push(...((value.kind === "array" ? value.items : [value]) as ObjectNode[]));
      else if (!out.has(key)) out.set(key, value);
      else if (next === node) {
        const n = (repeats.get(key) ?? 1) + 1;
        repeats.set(key, n);
        out.set(`${key} (${n})`, value);
      }
    }
    for (const m of merged.reverse()) left.push(m);
  }
  return out;
}

/** `<<: *other` in YAML, which most libraries merge. In quotes, and so in JSON, it is a name like any other. */
const isMerge = (graph: ApiGraph, { file, start, end }: Range, value: Node) =>
  graph.documents.get(file)?.text.slice(start, end) === "<<" && (value.kind === "object" || (value.kind === "array" && value.items.every((v) => v.kind === "object")));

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

/** What a discriminator takes for each variant: the name of the schema, unless a mapping has it. */
function impliedNames(schema: ObjectNode, key: string, follow: (node: Node) => Followed | undefined): (string | undefined)[] {
  const variants = get(schema, key);
  if (variants?.kind !== "array") return [];
  const mapping = get(get(schema, "discriminator"), "mapping");
  const values = mapping?.kind === "object" ? mapping.entries.map((e) => e.value) : [];
  const mapped = new Set(values.map((v) => follow(v)?.target.node));
  const names = new Set(values.map((v) => (v.kind === "scalar" ? v.value : undefined)));
  return variants.items.map((variant) => {
    const target = follow(variant)?.target;
    if (target === undefined) return undefined;
    const name = String(target.pointer.at(-1) ?? target.doc.uri.split("/").pop()?.replace(/\.\w+$/, ""));
    return mapped.has(target.node) || names.has(name) ? undefined : name;
  });
}

/** What counts beside a reference instead of what is at its target. Of anything else, both count. */
const REPLACING = new Set(["$comment", "default", "deprecated", "description", "example", "examples", "summary", "title"]);

interface Followed {
  readonly target: Target;
  /** Whether it has other entries beside the reference. */
  readonly isMixed: boolean;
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
    if (target === undefined || node.kind !== "object" || node.entries.length === 1) return target && { target, isMixed: false, whole: target.node };
    const beside = node.entries.filter((e) => e.key !== "$ref");
    const own = target.node.kind === "object" ? target.node.entries : [{ key: "what $ref leads to", keyRange: node.range, value: target.node }];
    const nextTo = new Map(beside.map((e) => [e.key, e.value]));
    const isReplaced = (key: string, value: Node) => {
      const other = nextTo.get(key);
      return other !== undefined && (REPLACING.has(key) || (other.kind === "scalar" && value.kind === "scalar" && Object.is(other.value, value.value)));
    };
    // A key can be there twice then, which is something else than having it once
    return { target, isMixed: true, whole: { kind: "object", range: target.node.range, entries: [...own.filter((e) => !isReplaced(e.key, e.value)), ...beside] } };
  };
  return (node) => {
    // Most texts name nothing, and there are many
    if (node.kind === "array" || (node.kind === "scalar" ? typeof node.value !== "string" || !/^[^\s#]*(?:#|\.(?:json|ya?ml)$)/i.test(node.value) : refOf(node) === undefined)) return undefined;
    if (!known.has(node)) known.set(node, find(node));
    return known.get(node);
  };
}

/** Written in another way, such as 0x10, only its value is known. */
const isSameNumber = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined || a === b;

/** A number as it is written, without what makes no difference: `Number` rounds a large one. */
function numberOf(graph: ApiGraph, { value, range }: ScalarNode): string | undefined {
  if (typeof value !== "number") return undefined;
  const text = graph.documents.get(range.file)?.text.slice(range.start, range.end) ?? "";
  const [, sign = "", whole = "", rest = "", exponent = "0"] = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text) ?? [];
  if (whole === "" && rest === "") return undefined;
  const digits = `${whole}${rest}`.replace(/^0+/, "");
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return end === 0 ? "0" : `${sign === "-" ? "-" : ""}${digits.slice(0, end)}e${Number(exponent) - rest.length + digits.length - end}`;
}
