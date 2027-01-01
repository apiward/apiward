/** Where two descriptions have another content, however it is written and spread over files. */
import { at as nodeAt, encodePointer, get, type ApiGraph, type Node, type ObjectNode, type PointerSegment, type Range, type ScalarNode, type Target } from "@apiward/engine";
import { isMappedFile, mappingTarget } from "@apiward/format-openapi";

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
}

interface Step { readonly key: PointerSegment; readonly up: Step | undefined; readonly depth: number }
const below = (up: Step | undefined, key: PointerSegment): Step => ({ key, up, depth: (up?.depth ?? 0) + 1 });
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
  const reported = new Set<Node>();
  const differs = (at: Step | undefined, node: Node | undefined) => {
    // Several references can lead to the same place. Without following them, it is another place that YAML has an alias for
    if (follow && node !== undefined) {
      if (reported.has(node)) return;
      reported.add(node);
    }
    if (++count <= SHOWN) first.push(encodePointer(pathOf(at)));
  };
  const left: Pair[] = [{ a: before.entry?.root, b: after.entry?.root, at: undefined, hops: 0 }];
  const seen = new Map<Node, Set<Node>>();
  const met = new Set<Node>();
  /** What only the published one has in its components: it can come from another file. */
  const added: { readonly at: Step | undefined; readonly node: Node | undefined; readonly name: string }[] = [];
  const used = new Set<string>();
  const [followBefore, followAfter] = [follower(before), follower(after)];
  const use = ({ pointer }: Target) => used.add(encodePointer(pointer.slice(0, pointer[0] === "components" ? 3 : 2)));
  let pairs = 0;
  const goOn = (a: Node, b: Node, at: Step | undefined, hops: number) => {
    let known = seen.get(a);
    if (known === undefined) seen.set(a, (known = new Set()));
    if (known.has(b)) return;
    known.add(b);
    met.add(b);
    if (++pairs > ENOUGH_PAIRS && pairs > MOST_PER_NODE * Math.max(seen.size, met.size)) throw new PlacesProblem(CIRCLES);
    left.push({ a, b, at, hops });
  };

  // `R` is a value of an enum there, and `"R"` isn't
  const isGraphql = before.roots !== undefined;
  let steps = 0;
  const step = (count = 1) => {
    if ((steps += count) > MOST_STEPS) throw new PlacesProblem(CIRCLES);
  };
  const [namesBefore, namesAfter] = [namesOf(before, followBefore, step), namesOf(after, followAfter, step)];
  const isSameName = (a: ReadonlySet<string> = new Set(), b: ReadonlySet<string> = new Set()) => a.size + b.size === 0 || share(a, b, step);
  /** Variants with another name, if the name is what clients send. */
  const renamed = (a: ObjectNode, b: ObjectNode): PointerSegment[][] => {
    if (get(a, "discriminator") === undefined) return [];
    return ["oneOf", "anyOf"].flatMap((key) => {
      const [x, y] = [namesBefore.ofVariants(a, key), namesAfter.ofVariants(b, key)];
      return x.length !== y.length ? [] : x.flatMap((names, i) => (isSameName(names, y[i]) ? [] : [[key, i]]));
    });
  };

  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    step();
    const { a, b, at, hops } = next;
    if (a === undefined || b === undefined) {
      const path = follow && a === undefined && (at?.depth ?? 0) <= 3 ? pathOf(at) : [];
      if (b?.kind === "object" && isGroup(path)) for (const [key, value] of entriesOf(after, b)) left.push({ a: undefined, b: value, at: below(at, key), hops: 0 });
      else if (isGroup(path.slice(0, -1))) added.push({ at, node: b, name: encodePointer(path) });
      else differs(at, b ?? a);
      continue;
    }
    if (follow && hops < MOST_HOPS) {
      const isMapped = a.kind === "scalar" && at?.up !== undefined && (at.key === "defaultMapping" ? at.up.key : at.up.key === "mapping" ? at.up.up?.key : undefined) === "discriminator";
      const [x, y] = [followBefore(a, isMapped), followAfter(b, isMapped)];
      // Once for all references behind each other. A variant can extend its parent too, and then has the same node
      if (hops === 0 && (x ?? y) !== undefined && a.kind === "object" && b.kind === "object" && !isSameName(namesBefore.of(a), namesAfter.of(b)) && (namesBefore.isSent(a) || namesAfter.isSent(b)))
        differs(y === undefined ? at : stepsOf(y.target.pointer), namesAfter.endOf(b));
      if (x !== undefined && y !== undefined && a.kind === b.kind) {
        use(y.target);
        // What is beside a reference can also be beside another one that it leads to
        const isBare = !x.isMixed && !y.isMixed;
        goOn(x.whole, y.whole, isBare ? stepsOf(y.target.pointer) : at, hops + 1);
        continue;
      }
      if (isMapped) {
        if (x === undefined && a.kind === "scalar" && typeof a.value === "string" && isMappedFile(a.value)) throw new PlacesProblem(`the reviewed one names ${a.value} in a discriminator, which can't be found`);
        // The same text, but only one leads somewhere
        if (x !== undefined && y === undefined) {
          differs(at, b);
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
        goOn(found?.whole ?? a, there?.whole ?? b, there === undefined || there.isMixed ? at : stepsOf(there.target.pointer), hops + 1);
        continue;
      }
    }
    if (a.kind === "object" && b.kind === "object") {
      if (follow) for (const place of renamed(a, b)) {
        const variant = nodeAt(b, place);
        differs(stepsOf([...pathOf(at), ...place]), variant && namesAfter.endOf(variant));
      }
      const [x, y] = [entriesOf(before, a), entriesOf(after, b)];
      const keys = [...new Set([...x.keys(), ...y.keys()])].reverse();
      for (const key of keys) left.push({ a: x.get(key), b: y.get(key), at: below(at, key), hops: 0 });
    } else if (a.kind === "array" && b.kind === "array" && a.items.length === b.items.length) {
      for (let i = a.items.length - 1; i >= 0; i--) left.push({ a: a.items[i], b: b.items[i], at: below(at, i), hops: 0 });
    } else if (a.kind !== "scalar" || b.kind !== "scalar" || !Object.is(a.value, b.value) || !isSameNumber(numberOf(before, a), numberOf(after, b)) || (isGraphql && (a.style === "plain") !== (b.style === "plain"))) differs(at, b);
  }
  for (const { at, node, name } of added) if (!used.has(name)) differs(at, node);
  return { count, first };
}

function pathOf(at: Step | undefined): PointerSegment[] {
  const path: PointerSegment[] = [];
  for (let s = at; s !== undefined; s = s.up) path.push(s.key);
  return path.reverse();
}

const stepsOf = (path: readonly PointerSegment[]) => path.reduce<Step | undefined>((step, segment) => below(step, segment), undefined);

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

/** What schemas are called, as clients send these names where a discriminator has no mapping for them. */
interface Names {
  /** Undefined for a variant with a mapping. */
  readonly ofVariants: (schema: ObjectNode, key: string) => (ReadonlySet<string> | undefined)[];
  /** None for a schema that is written in place. */
  readonly of: (node: Node) => ReadonlySet<string>;
  /** Whether a schema extends one with a discriminator, also through others, and has no mapping there. */
  readonly isSent: (node: Node) => boolean;
  /** Where references lead in the end. */
  readonly endOf: (node: Node) => Node;
}

function namesOf(graph: ApiGraph, follow: Follow, step: (count?: number) => void): Names {
  const endOf = (node: Node, isMapped = false): Node => {
    let end = follow(node, isMapped)?.target.node ?? node;
    for (let hops = 0; hops < MOST_HOPS; hops++) {
      const next = follow(end)?.target.node;
      if (next === undefined) break;
      end = next;
    }
    return end;
  };
  /** The components of the description itself: one can only refer to a file, or to another one. */
  const components = new Map<Node, Set<string>>();
  // Not the root of the entry: that can be only a part
  const root = graph.entry && (graph.documents.get(graph.entry.uri)?.root ?? graph.entry.root);
  for (const group of [get(get(root, "components"), "schemas"), get(root, "definitions")]) {
    if (group?.kind !== "object") continue;
    for (const { key, value } of group.entries) {
      const end = endOf(value);
      const known = components.get(end);
      if (known === undefined) components.set(end, new Set([key]));
      else known.add(key);
    }
  }
  const of = (node: Node): ReadonlySet<string> => {
    const known = components.get(endOf(node));
    if (known !== undefined) return known;
    const target = follow(node)?.target;
    return new Set(target === undefined ? [] : [String(target.pointer.at(-1) ?? target.doc.uri.split("/").pop()?.replace(/\.\w+$/, ""))]);
  };
  /** What each schema with a discriminator has in its mapping: schemas, and names of them. */
  const mappings = new Map<Node, { readonly nodes: ReadonlySet<Node>; readonly names: ReadonlySet<unknown> }>();
  const isMapped = (parent: Node, node: Node): boolean => {
    let known = mappings.get(parent);
    if (known === undefined) {
      const mapping = get(get(parent, "discriminator"), "mapping");
      const values = mapping?.kind === "object" ? mapping.entries.map((e) => e.value) : [];
      known = { nodes: new Set(values.map((v) => endOf(v, true))), names: new Set(values.map((v) => (v.kind === "scalar" ? v.value : undefined))) };
      mappings.set(parent, known);
    }
    const { nodes, names } = known;
    return nodes.has(endOf(node)) || share(of(node), names, step);
  };
  const sent = new Map<Node, boolean>();
  const find = (schema: Node): boolean => {
    const own = endOf(schema);
    const met = new Set<Node>([own]);
    // A set also goes through what is added meanwhile
    for (const node of met) {
      const discriminator = get(node, "discriminator");
      // In Swagger 2.0, where it is a text, clients can send the name of the parent too
      if (discriminator !== undefined && (node !== own || discriminator.kind === "scalar") && !isMapped(node, schema)) return true;
      const all = get(node, "allOf");
      if (all?.kind !== "array") continue;
      step(all.items.length);
      for (const item of all.items) met.add(endOf(item));
    }
    return false;
  };
  return {
    of,
    endOf,
    ofVariants: (schema, key) => {
      const variants = get(schema, key);
      return variants?.kind === "array" ? variants.items.map((variant) => (isMapped(schema, variant) ? undefined : of(variant))) : [];
    },
    isSent: (node) => {
      const end = endOf(node);
      let known = sent.get(end);
      if (known === undefined) sent.set(end, (known = find(node)));
      return known;
    },
  };
}

/** Whether something is in both. A schema can have thousands of names. */
function share(a: ReadonlySet<unknown>, b: ReadonlySet<unknown>, step: (count: number) => void): boolean {
  const [few, many] = a.size < b.size ? [a, b] : [b, a];
  step(few.size);
  for (const x of few) if (many.has(x)) return true;
  return false;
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

/** `isMapped`: the text is a value of a discriminator's mapping, which can also be the name of a component. */
type Follow = (node: Node, isMapped?: boolean) => Followed | undefined;

function follower(graph: ApiGraph): Follow {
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
  const find = (node: Node, isMapped: boolean): Followed | undefined => {
    const from = graph.documents.get(node.range.file);
    const target = isMapped ? from && mappingTarget(graph, from, node) : targetOf(node);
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
  return (node, isMapped = false) => {
    // Most texts name nothing, and there are many
    if (!isMapped && (node.kind === "array" || (node.kind === "scalar" ? typeof node.value !== "string" || !/^[^\s#]*(?:#|\.(?:json|ya?ml)$)/i.test(node.value) : refOf(node) === undefined))) return undefined;
    if (!known.has(node)) known.set(node, find(node, isMapped));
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
