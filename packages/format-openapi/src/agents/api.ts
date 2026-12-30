/** What the rules for agents look at: the operations that become tools, their parameters and the schemas of their bodies. */
import { guide, encodePointer, get, isArray, isObject, isString, type Category, type Node, type Rule, type RuleContext, type SeveritySetting } from "@apiward/engine";
import { child, entries, follow, text, type Place } from "../kong/api.ts";
import { costOf, isCut, operationsOfParts, partsOf, partsWithContent, sizeOf } from "../path-item.ts";
import type { Family } from "../types.ts";

export const LONGEST = 64;
/** A schema with more parts than this isn't judged. */
export const MOST_PARTS = 200;
/** Parts, parameters and operations to read again for paths that have more next to a `$ref`: many can share a long chain. */
const MOST_READ = 1_000_000;

export interface Operation extends Place {
  readonly method: string;
  /** The parts of its path item that have parameters. What is next to a `$ref` comes before what that leads to. */
  readonly items: readonly Place[];
  /** Its path item leads to something that can't be read, and that can have parameters. */
  readonly isIncomplete: boolean;
  /** The last parts of the paths that lead to it, as in `simple`, without parameters. */
  readonly last: ReadonlySet<string>;
}

export interface Api {
  readonly ctx: RuleContext;
  readonly family: Family;
  /** Each once: thousands of paths can lead to one path item with thousands of operations. */
  readonly operations: readonly Operation[];
  /** Each once for the same parameters, which differ if paths have their own next to a `$ref`. For rules that look at them. */
  readonly uses: readonly Operation[];
  /** What was reported and where, as an operation can come again with other parameters. */
  readonly told: Map<Node, Set<string>>;
}

/** `undefined`: a part of it isn't known, such as a file that wasn't loaded. */
export type Answer = boolean | undefined;

export function rule(name: string, category: Category, severity: SeveritySetting, why: string, howToFix: string, run: (api: Api) => void): (family: Family) => Rule {
  return (family) => ({
    meta: { id: `agents/${name}`, category, severity, formats: ["openapi"], why, howToFix, docs: guide("agents", `agents${name}`) },
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { operations, uses, unread, paths } = operationsIn(ctx, family);
        const api: Api = { ctx, family, operations, uses, told: new Map() };
        run(api);
        if (unread > 0 && paths !== undefined) report(api, paths, `${unread.toLocaleString("en-US")} paths weren't checked: too many paths have a $ref with more next to it, and share long chains or many operations`);
      },
    }),
  });
}

interface InGraph {
  readonly operations: readonly Operation[];
  readonly uses: readonly Operation[];
  /** How many paths were left out. */
  readonly unread: number;
  readonly paths?: Place;
}

/** All rules of the pack ask for the same ones. */
function operationsIn(ctx: RuleContext, family: Family): InGraph {
  let known = inGraphs.get(ctx.graph);
  if (known === undefined) inGraphs.set(ctx.graph, (known = findOperations(ctx, family)));
  return known;
}
const inGraphs = new WeakMap<RuleContext["graph"], InGraph>();

/** Only what `paths` leads to: webhooks and callbacks are calls that the API makes, and can share a path item with it. */
function findOperations(ctx: RuleContext, family: Family): InGraph {
  const doc = ctx.graph.entry;
  const start = doc === undefined ? undefined : get(doc.root, "paths");
  if (doc === undefined || start === undefined) return { operations: [], uses: [], unread: 0 };
  const paths = follow(ctx, { doc, pointer: ["paths"], node: start });
  const isNewStart = unseen();
  const names = new Map<Node, Set<string>>();
  const ids = new Map<Node, number>();
  /** The lists of parameters that an operation came with. */
  const seen = new Map<Node, Set<string>>();
  const operations: Operation[] = [];
  const uses: Operation[] = [];
  let toRead = MOST_READ;
  let unread = 0;
  for (const e of entries(paths.node)) {
    if (!e.key.startsWith("/")) continue;
    const all = partsOf(ctx.graph, { doc: paths.doc, pointer: [...paths.pointer, e.key], node: e.value }, toRead > 0 ? Infinity : 2);
    if (toRead <= 0 && all.length > 1) {
      unread++;
      continue;
    }
    if (all.length > 1) toRead -= all.length;
    const parts = partsWithContent(all, family);
    for (const { node } of parts) {
      const last = names.get(node) ?? new Set();
      names.set(node, last);
      // A few are enough: thousands of paths can share an item with thousands of operations
      if (last.size < 20) last.add(lastPart(e.key));
      last.delete("");
    }
    if (!isNewStart(parts[0] as Place)) continue;
    const here = operationsOfParts(parts, family);
    if (parts.length > 1) {
      const cost = costOf(parts, here.length) + sizeOf(here);
      if (cost > toRead) {
        toRead -= costOf(parts, 0);
        unread++;
        continue;
      }
      toRead -= cost;
    }
    const items = parts.filter(({ node }) => get(node, "parameters") !== undefined);
    const isIncomplete = isCut(ctx.graph, all.at(-1) as Place);
    const key = `${isIncomplete ? "?" : ""}${items.map(({ node }) => ids.get(node) ?? (ids.set(node, ids.size), ids.get(node))).join()}`;
    for (const o of here) {
      const place = follow(ctx, { doc: o.item.doc, pointer: [...o.item.pointer, ...o.path], node: o.node });
      const before = seen.get(place.node) ?? new Set();
      if (before.has(key)) continue;
      seen.set(place.node, before.add(key));
      const operation: Operation = { ...place, method: o.method, items, isIncomplete, last: names.get(o.item.node) ?? new Set<string>() };
      uses.push(operation);
      if (before.size === 1) operations.push(operation);
    }
  }
  return { operations, uses, unread, paths };
}

/** "/v2/order-items/" and "/v2/orderItems.json" end with "orderitems", and "/orders/{id}" with a parameter. */
function lastPart(path: string): string {
  const parts = path.split("/").filter((p) => p !== "");
  const last = parts.at(-1) ?? "";
  return last.includes("{") ? "" : simple(last.replace(/\.(?:json|xml)$/i, ""));
}

/** Where a `$ref` leads. All rules of the pack ask for the same ones, thousands of times. */
export function targetOf({ ctx }: Api, p: Place): Place | undefined {
  let known = targets.get(ctx.graph);
  if (known === undefined) targets.set(ctx.graph, (known = new Map()));
  if (!known.has(p.node)) {
    const target = ctx.resolve(p.doc, p.node);
    known.set(p.node, target && { doc: target.doc, pointer: target.pointer, node: target.node });
  }
  return known.get(p.node);
}
const targets = new WeakMap<RuleContext["graph"], Map<Node, Place | undefined>>();

export function unseen(): (p: Place) => boolean {
  const seen = new Set<Node>();
  return ({ node }) => !seen.has(node) && seen.add(node) !== undefined;
}

/** Marks the key of a place, and not all that is in it. */
export function report({ ctx, told }: Api, p: Place, message: string, detail?: string): void {
  const before = told.get(p.node) ?? new Set();
  const said = `${encodePointer(p.pointer)} ${message}`; // an alias in YAML has the same node in several places
  if (before.has(said)) return;
  told.set(p.node, before.add(said));
  const key = p.pointer.at(-1);
  const owner = child({ doc: p.doc, pointer: [], node: p.doc.root }, ...p.pointer.slice(0, -1));
  if (owner !== undefined && isObject(owner.node) && key !== undefined) ctx.reportAt(p.doc, owner.pointer, owner.node, message, String(key), undefined, detail);
  else ctx.reportAt(p.doc, p.pointer, p.node, message, undefined, undefined, detail);
}

/** Remembers what was found out about a node: many schemas can share a large part. */
export function remember<T>(find: (p: Place) => T): (p: Place) => T {
  const known = new Map<Node, T>();
  return (p) => {
    if (!known.has(p.node)) known.set(p.node, find(p));
    return known.get(p.node) as T;
  };
}

// ---------------------------------------------------------------------------
// Schemas

interface Budget {
  left: number;
}

/** Whether a schema is what `own` looks for, by itself, by what it refers to or its `allOf`, or in each `oneOf` or `anyOf` variant. */
function holds(api: Api, p: Place, own: (p: Place) => Answer, budget: Budget): Answer {
  if (--budget.left < 0) return undefined;
  const ref = isString(get(p.node, "$ref"));
  // Before OpenAPI 3.1, nothing next to a `$ref` counts
  const alone = ref && (api.family === "2.0" || api.family === "3.0");
  const answers: Answer[] = [alone ? false : own(p)];
  if (answers[0] === true) return true;
  const inside = (q: Place) => holds(api, q, own, budget);
  if (ref) {
    const target = targetOf(api, p);
    answers.push(target === undefined ? undefined : inside(target));
  }
  if (!alone) {
    if (get(p.node, "$dynamicRef") !== undefined) answers.push(undefined);
    for (const part of list(p, "allOf")) {
      if (answers.includes(true) || budget.left < 0) break;
      answers.push(inside(part));
    }
    for (const key of ["oneOf", "anyOf"]) {
      const variants: Answer[] = [];
      for (const v of list(p, key)) {
        if (budget.left < 0) return undefined;
        if (text(get(v.node, "type")) === "null") continue;
        variants.push(inside(v));
        if (variants.at(-1) === false) break;
      }
      if (variants.length > 0) answers.push(variants.includes(false) ? false : variants.includes(undefined) ? undefined : true);
    }
  }
  return answers.includes(true) ? true : answers.includes(undefined) ? undefined : false;
}
/** `own`, asked about whole schemas. Each is only gone through once, and so are the parts that they share. */
export function asker(api: Api, own: (p: Place) => Answer): (p: Place) => Answer {
  const known = remember(own);
  const whole = remember((p) => holds(api, p, known, { left: MOST_PARTS }));
  return (p) => {
    // Many places can refer to the same schema
    for (let i = 0; i < MOST_PARTS && isString(get(p.node, "$ref")) && entries(p.node).length === 1; i++) {
      const target = targetOf(api, p);
      if (target === undefined) return undefined;
      p = target;
    }
    return whole(p);
  };
}

/** One at a time: a list can be very long, and is often left early. */
export function* list(p: Place, key: string): Generator<Place> {
  const node = get(p.node, key);
  if (isArray(node)) for (const [i, item] of node.items.entries()) yield { doc: p.doc, pointer: [...p.pointer, key, i], node: item };
}

const FORM = /^(?:multipart\/form-data|application\/x-www-form-urlencoded)\s*(?:;|$)/i;
export const isJsonOrForm = (type: string) => isJson(type) || FORM.test(type);
const isJson = (type: string) => /^[^/;]+\/(?:[^/;]+\+)?json\s*(?:;|$)/i.test(type);

export type Schemas = readonly Place[];
export const NONE: Schemas = [];

/**
 * Finds the schemas of a response or a request body, for the media types that `reads` accepts: the same list for the same one, as thousands of operations can
 * share one with thousands of media types. In Swagger 2.0, the media types are those of the operation or of the document.
 */
export function schemaFinder(api: Api, of: "response" | "request", reads: (type: string) => boolean = isJson): (o: Operation, p: Place) => Schemas {
  if (api.family === "2.0") {
    const hasJson = remember(({ node }) => !isArray(node) || node.items.length === 0 || node.items.some((t) => reads(text(t) ?? "")));
    const schemaOf = remember((p): Schemas => [child(p, "schema")].filter((x) => x !== undefined));
    return (o, p) => {
      const key = of === "request" ? "consumes" : "produces";
      const node = get(o.node, key) ?? get(api.ctx.graph.entry?.root, key);
      return node === undefined || hasJson({ ...p, node }) ? schemaOf(p) : NONE;
    };
  }
  const find = remember((p): Schemas =>
    entries(get(p.node, "content"))
      .filter((e) => reads(e.key))
      .map((e) => child(follow(api.ctx, { doc: p.doc, pointer: [...p.pointer, "content", e.key], node: e.value }), "schema"))
      .filter((x) => x !== undefined),
  );
  return (_, p) => find(p);
}

/** The schemas, with what they refer to and their `allOf`; the first 200 of them. */
export function partsIn(api: Api, all: Schemas): Schemas {
  const parts = new Map<Node, Place>();
  const open = all.slice(0, MOST_PARTS).reverse();
  let left = MOST_PARTS;
  for (let p = open.pop(); p !== undefined && parts.size < MOST_PARTS; p = open.pop()) {
    if (parts.has(p.node)) continue;
    const target = isString(get(p.node, "$ref")) ? targetOf(api, p) : undefined;
    if (target !== undefined) open.push(target);
    // Before OpenAPI 3.1, nothing next to a `$ref` counts
    if (isString(get(p.node, "$ref")) && (api.family === "2.0" || api.family === "3.0")) {
      if (--left < 0) break; // also stops circles
      continue;
    }
    parts.set(p.node, p);
    for (const part of list(p, "allOf")) {
      if (--left < 0) break;
      open.push(part);
    }
  }
  return [...parts.values()];
}

/** Remembers what was found out about a list of schemas. */
export function perList<T>(find: (all: Schemas) => T): (all: Schemas) => T {
  const known = new Map<Schemas, T>();
  return (all) => {
    if (!known.has(all)) known.set(all, find(all));
    return known.get(all) as T;
  };
}

export function responses(api: Api, o: Operation, status: RegExp): Place[] {
  return entries(get(o.node, "responses")).flatMap((e) => (status.test(e.key) ? [follow(api.ctx, { doc: o.doc, pointer: [...o.pointer, "responses", e.key], node: e.value })] : []));
}

/** "page[limit]", "page_limit" and "pageLimit" are the same name. */
export const simple = (name: string) => name.slice(0, 100).toLowerCase().replace(/[^a-z\d]/g, "");
export const isTrue = (n: Node | undefined) => n?.kind === "scalar" && n.value === true;
export const isFalse = (n: Node | undefined) => n?.kind === "scalar" && n.value === false;

interface Found {
  readonly places: readonly Place[];
  /** One of the parameters is in a file that wasn't loaded: it can be the one. */
  readonly unknown: boolean;
}

/** The parameters that `is` accepts, of the operation or else of its path. */
export function parameterFinder(api: Api, is: (p: Node) => boolean): (o: Operation) => Found {
  const inList = remember((owner): Found => {
    const all = [...list(owner, "parameters")].map((p) => follow(api.ctx, p));
    return { places: all.filter((p) => is(p.node)), unknown: all.some(isLost) };
  });
  return (o) => {
    const key = ({ node }: Place) => JSON.stringify([text(get(node, "in")), text(get(node, "name"))]);
    const places = new Map<string, Place>();
    const lists = [o, ...o.items].map(inList);
    // Those of the operation count instead of those of the path
    for (const list of lists) for (const p of list.places) if (!places.has(key(p))) places.set(key(p), p);
    return { places: [...places.values()], unknown: o.isIncomplete || lists.some((list) => list.unknown) };
  };
}

/** After `follow`, a `$ref` is one that leads nowhere. */
export const isLost = (p: Place) => isString(get(p.node, "$ref"));

/** Finds the schemas that the body of a request can have, for the media types that `reads` accepts; undefined if its `$ref` leads nowhere. */
export function bodyFinder(api: Api, reads: (type: string) => boolean): (o: Operation) => Schemas | undefined {
  const schemas = schemaFinder(api, "request", reads);
  const find = parameterFinder(api, (p) => text(get(p, "in")) === "body");
  return (o) => {
    const at = api.family === "2.0" ? find(o) : undefined;
    if (at?.unknown === true) return undefined;
    const body = at === undefined ? child(o, "requestBody") : at.places[0];
    if (body === undefined) return NONE;
    const target = follow(api.ctx, body);
    return isLost(target) ? undefined : schemas(o, target);
  };
}

/** The only values that a schema allows, if it lists them. */
export function fixed(node: Node): readonly Node[] {
  const [one, some] = [get(node, "const"), get(node, "enum")];
  return one !== undefined ? [one] : isArray(some) ? some.items : [];
}

export const nameOf = (p: Place): string => text(get(p.node, "name")) ?? "";

/** Remembers what was found out about a text: thousands of operations can share a very long one. */
export function perText<T>(find: (s: string) => T): (s: string) => T {
  const known = new Map<string, T>();
  return (s) => {
    if (!known.has(s)) known.set(s, find(s));
    return known.get(s) as T;
  };
}
