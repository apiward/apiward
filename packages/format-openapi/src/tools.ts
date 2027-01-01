/** What each operation takes as a tool of an AI agent: its name, texts and input schema, as compact JSON. */
import { get, isArray, isObject, isString, type ApiGraph, type ApiTools, type Node, type RuleContext, type Target, type ToolSize } from "@apiward/engine";
import { dynamicTargets } from "./assemble.ts";
import { child, entries, follow, text, type Place } from "./kong/api.ts";
import { costOf, operationsOfParts, partsOf, partsWithContent } from "./path-item.ts";
import { familyOf } from "./types.ts";

/** Descriptions that take more steps than this aren't measured. Stripe's takes 225,000. */
const MOST_STEPS = 3_000_000;
class TooLarge extends Error {}

/** What isn't sent to a model, or is counted where a reference leads to it. */
const LEFT_OUT = /^(?:x-.*|examples?|externalDocs|xml|\$comment|\$defs|definitions)$/;
const MAPS = new Set(["properties", "patternProperties", "dependentSchemas"]);
const LISTS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const SINGLE = new Set(["items", "additionalProperties", "unevaluatedProperties", "unevaluatedItems", "not", "if", "then", "else", "contains", "propertyNames"]);
/** In Swagger 2.0, the schema of a parameter is in the parameter itself. */
const OF_PARAMETER = new Set(["name", "in", "required", "description", "collectionFormat", "allowEmptyValue"]);

const ABOUT = new Set(["description"]);
/** Headers that OpenAPI says to ignore as parameters: the media types and the log-in are described elsewhere. */
const NOT_PARAMETERS = /^(?:accept|content-type|authorization)$/i;

/** A part as JSON, and the schemas that it refers to. */
/** What a part leads to. */
interface Uses {
  readonly refs: Place[];
  /** Its schemas that a `$dynamicRef` can mean. */
  readonly anchors: Set<Node>;
  /** For each `$dynamicRef` that can mean several schemas, all of them. */
  readonly several: Set<readonly Target[]>;
}

interface Part {
  readonly length: number;
  readonly refs: readonly Place[];
  readonly anchors: ReadonlySet<Node>;
  readonly several: ReadonlySet<readonly Target[]>;
}

export function toolsOf(graph: ApiGraph, version: string): ApiTools | undefined {
  const family = familyOf(version);
  const doc = graph.entry;
  if (family === undefined || doc === undefined) return undefined;
  const old = family === "2.0" || family === "3.0";
  const ctx: Pick<RuleContext, "graph" | "resolve"> = { graph, resolve: (from, node) => { const ref = get(node, "$ref"); return isString(ref) ? graph.resolve(from, ref.value, node) : undefined; } };
  let left = MOST_STEPS;
  const step = (n = 1) => {
    if ((left -= n) < 0) throw new TooLarge();
  };
  /** A long text is as much work as many short ones, each time that it comes up. */
  const quoted = (s: string) => {
    step(1 + s.length / 32);
    return JSON.stringify(s).length;
  };
  /** `"key":` */
  const key = (s: string) => quoted(s) + 1;
  /** References that lead nowhere: what is behind them is missing in the size. */
  const lost = new Set<Node>();
  const target = (p: Place): Place => {
    const end = follow(ctx, p);
    if (get(end.node, "$ref") !== undefined) lost.add(end.node);
    return end;
  };

  const lengths = new Map<Node, number>();
  const json = (node: Node): number => {
    const known = lengths.get(node);
    if (known !== undefined) return known;
    step();
    let n: number;
    if (isObject(node)) n = Math.max(2, 1 + node.entries.reduce((sum, e) => sum + key(e.key) + json(e.value) + 1, 0));
    else if (isArray(node)) n = Math.max(2, 1 + node.items.reduce((sum, v) => sum + json(v) + 1, 0));
    else n = isString(node) ? quoted(node.value) : node.kind === "scalar" ? (JSON.stringify(node.value) ?? "null").length : 4;
    lengths.set(node, n);
    return n;
  };

  /** By itself, or by the schema that it refers to: a request shouldn't have it. */
  const isAnswer = (p: Place): boolean => {
    const ref = get(p.node, "$ref") !== undefined;
    return (!(old && ref) && isTrue(get(p.node, "readOnly"))) || (ref && isTrue(get(follow(ctx, p).node, "readOnly")));
  };

  const NO_ANSWERS: ReadonlySet<string> = new Set();
  const answersOf = new Map<Node, ReadonlySet<string>>();
  /** The names of the properties that only answers have. */
  const answersIn = (p: Place): ReadonlySet<string> => {
    const properties = entries(get(p.node, "properties"));
    if (properties.length === 0) return NO_ANSWERS;
    step(properties.length);
    let found = answersOf.get(p.node);
    if (found === undefined) answersOf.set(p.node, (found = new Set(properties.flatMap((e) => (isAnswer({ doc: p.doc, pointer: [...p.pointer, "properties", e.key], node: e.value }) ? [e.key] : [])))));
    return found;
  };

  const schema = (p: Place, uses: Uses, leaveOut?: ReadonlySet<string>): number => {
    step();
    if (!isObject(p.node)) return json(p.node);
    let n = 1;
    const ref = get(p.node, "$ref");
    const at = (name: string, node: Node, ...more: (string | number)[]): Place => ({ doc: p.doc, pointer: [...p.pointer, name, ...more], node });
    const answers = answersIn(p);
    if (!old && get(p.node, "$dynamicAnchor") !== undefined) uses.anchors.add(p.node);
    const defs = !old ? entries(get(p.node, "$defs")) : [];
    step(defs.length);
    for (const e of defs) if (get(e.value, "$dynamicAnchor") !== undefined) uses.refs.push(at("$defs", e.value, e.key));
    for (const { key: name, value } of p.node.entries) {
      if (LEFT_OUT.test(name) || leaveOut?.has(name) || (old && ref !== undefined && name !== "$ref")) continue;
      let size: number;
      if (name === "$ref" && isString(value)) {
        const t = ctx.resolve(p.doc, p.node);
        if (t !== undefined) uses.refs.push({ doc: t.doc, pointer: t.pointer, node: t.node });
        else lost.add(p.node);
        size = t === undefined ? quoted(value.value) : quoted(`#/$defs/${nameOf(t)}`);
      } else if (name === "$dynamicRef" && isString(value)) {
        const dynamic = dynamicTargets(ctx.graph, p.doc, p.node);
        const targets = dynamic?.lost === true ? [] : dynamic?.targets;
        const [t] = targets ?? [];
        if (targets !== undefined && targets.length > 1) uses.several.add(targets);
        else if (t !== undefined) uses.refs.push({ doc: t.doc, pointer: t.pointer, node: t.node });
        if (targets?.length === 0) lost.add(p.node);
        size = quoted(value.value);
      } else if (name === "required" && isArray(value) && answers.size > 0) {
        step(value.items.length);
        const left = value.items.filter((v) => !answers.has(text(v) ?? ""));
        if (left.length === 0) continue;
        size = 1 + left.reduce((sum, v) => sum + json(v) + 1, 0);
      } else if (MAPS.has(name) && isObject(value)) size = Math.max(2, 1 + value.entries.filter((e) => name !== "properties" || !answers.has(e.key)).reduce((sum, e) => sum + key(e.key) + schema(at(name, e.value, e.key), uses) + 1, 0));
      else if (LISTS.has(name) && isArray(value)) size = Math.max(2, 1 + value.items.reduce((sum, v, i) => sum + schema(at(name, v, i), uses) + 1, 0));
      else if (SINGLE.has(name) && isObject(value)) size = schema(at(name, value), uses);
      else size = json(value);
      n += key(name) + size + 1;
    }
    return Math.max(2, n);
  };

  /** Many operations share parameters, bodies and schemas. */
  const parts = new Map<Node, Part>();
  const measured = (p: Place, measure: (uses: Uses) => number): Part => {
    step();
    const known = parts.get(p.node);
    if (known !== undefined) return known;
    const uses: Uses = { refs: [], anchors: new Set(), several: new Set() };
    const part = { length: measure(uses), ...uses };
    parts.set(p.node, part);
    return part;
  };

  /** `"name":{…},` */
  const parameter = (p: Place): Part =>
    measured(p, (uses) => {
      const inner = child(p, "schema") ?? first(child(p, "content"));
      const about = get(p.node, "description");
      const own = family === "2.0" ? schema(p, uses, OF_PARAMETER) : inner === undefined ? 2 : schema(inner, uses, isString(about) ? ABOUT : undefined);
      // The text goes into the schema, instead of the schema's own
      return key(text(get(p.node, "name")) ?? "") + own + (isString(about) ? key("description") + json(about) + (own > 2 ? 1 : 0) : 0) + 1;
    });

  /** The schema of the media type that a tool would send: JSON if there is one. */
  const first = (content: Place | undefined): Place | undefined => {
    const all = entries(content?.node);
    step(all.length);
    const chosen = all.find((e) => /^[^/;]+\/(?:[^/;]+\+)?json\s*(?:;|$)/i.test(e.key)) ?? all[0];
    if (content === undefined || chosen === undefined) return undefined;
    return child(target({ doc: content.doc, pointer: [...content.pointer, chosen.key], node: chosen.value }), "schema");
  };
  const body = (p: Place): Part =>
    measured(p, (uses) => {
      const inner = family === "2.0" ? child(p, "schema") : first(child(p, "content"));
      return key("body") + (inner === undefined ? 2 : schema(inner, uses)) + 1;
    });

  const listed = new Map<Node, Map<string, Place>>();
  const parametersOf = (owner: Place): ReadonlyMap<string, Place> => {
    const known = listed.get(owner.node);
    if (known !== undefined) return known;
    const all = new Map<string, Place>();
    const node = get(owner.node, "parameters");
    if (isArray(node)) for (const [i, item] of node.items.entries()) {
      const p = target({ doc: owner.doc, pointer: [...owner.pointer, "parameters", i], node: item });
      const name = text(get(p.node, "name")) ?? "";
      step(1 + name.length / 32);
      all.set(`${text(get(p.node, "in"))} ${name}`, p);
    }
    listed.set(owner.node, all);
    return all;
  };

  const size = (o: Place, items: readonly Place[], name: string): number => {
    const about = [get(o.node, "summary"), get(o.node, "description")].flatMap((n) => (isString(n) && n.value !== "" ? [json(n)] : []));
    let n = `{"name":,"description":,"inputSchema":{"type":"object","properties":{}}}`.length + quoted(name) + (about.length === 0 ? 2 : about.length === 1 ? (about[0] ?? 2) : (about[0] ?? 2) + (about[1] ?? 2) + 2); // with "\\n\\n" between them, and one pair of quotes
    const used: Part[] = [];
    let required = 0;
    const add = (part: Part, argument: string, needed: boolean) => {
      used.push(part);
      if (needed) required += quoted(argument) + 1;
    };
    const own = parametersOf(o);
    const add1 = (p: Place) => {
      const where = text(get(p.node, "in"));
      const needed = isTrue(get(p.node, "required"));
      if (where === "body") add(body(p), "body", needed);
      // Whatever calls the API sets the cookies
      else if (where !== undefined && where !== "cookie" && !(where === "header" && NOT_PARAMETERS.test(text(get(p.node, "name")) ?? ""))) add(parameter(p), text(get(p.node, "name")) ?? "", needed);
    };
    for (const p of own.values()) add1(p);
    const nearer = [own];
    for (const item of items) {
      const shared = parametersOf(item);
      for (const [id, p] of shared) {
        step(nearer.length);
        if (!nearer.some((list) => list.has(id))) add1(p);
      }
      nearer.push(shared);
    }
    const request = family === "2.0" ? undefined : child(o, "requestBody");
    if (request !== undefined) {
      const p = target(request);
      add(body(p), "body", isTrue(get(p.node, "required")));
    }
    if (required > 0) n += `,"required":[]`.length + required - 1;
    n += used.reduce((sum, p) => sum + p.length, 0) - (used.length > 0 ? 1 : 0);
    // Each shared schema once, whatever refers to it
    const seen = new Set<Node>();
    const open = used.flatMap((p) => p.refs);
    const anchors = new Set<Node>();
    const several = new Set<readonly Target[]>();
    const learn = (part: Part) => {
      step(part.anchors.size + part.several.size);
      for (const a of part.anchors) anchors.add(a);
      for (const targets of part.several) several.add(targets);
    };
    used.forEach(learn);
    let shared = 0;
    /** Which of several schemas it is, those that lead there say, mostly in their `$defs`. If none does, it can be each of them. */
    const unsaid = () => {
      const left = [...several].filter((targets) => (step(targets.length), !targets.some((t) => anchors.has(t.node))));
      several.clear();
      for (const t of left.flat()) open.push({ doc: t.doc, pointer: t.pointer, node: t.node });
      return open.pop();
    };
    for (let p = open.pop() ?? unsaid(); p !== undefined; p = open.pop() ?? unsaid()) {
      step();
      if (seen.has(p.node)) continue;
      seen.add(p.node);
      const place = p;
      const part = measured(place, (uses) => schema(place, uses));
      shared += key(nameOf(place)) + part.length + 1;
      for (const r of part.refs) open.push(r);
      learn(part);
    }
    return n + (seen.size > 0 ? `,"$defs":{}`.length + shared - 1 : 0);
  };

  const tools: ToolSize[] = [];
  try {
    const start = get(doc.root, "paths");
    const paths = start === undefined ? undefined : follow(ctx, { doc, pointer: ["paths"], node: start });
    const seen = new Set<Node>();
    /** The operations that are in the list, by their path item. */
    const counted = new Map<Node, Set<string>>();
    for (const e of entries(paths?.node)) {
      if (paths === undefined || !e.key.startsWith("/")) continue;
      const all = partsOf(graph, { doc: paths.doc, pointer: [...paths.pointer, e.key], node: e.value });
      step(all.length);
      target(all.at(-1) as Place); // is it lost?
      const parts = partsWithContent(all, family);
      const first = parts[0] as Place;
      if (seen.has(first.node)) continue; // another path with the same operations
      seen.add(first.node);
      const operations = operationsOfParts(parts, family);
      step(costOf(parts, 0) + operations.length);
      for (const { method, path, node, item } of operations) {
        // Those behind a reference can belong to another path as well
        const own = counted.get(item.node) ?? new Set();
        const at = path.join("/");
        if (own.has(at)) continue;
        counted.set(item.node, own.add(at));
        const o = target({ doc: item.doc, pointer: [...item.pointer, ...path], node });
        const operation = `${method} ${e.key}`;
        const name = text(get(o.node, "operationId")) || operation;
        step(operation.length / 32);
        tools.push({ name, operation, characters: size(o, parts, name) });
      }
    }
  } catch (err) {
    if (err instanceof TooLarge) return undefined;
    throw err;
  }
  tools.sort((a, b) => b.characters - a.characters || (a.operation < b.operation ? -1 : 1));
  return { characters: tools.reduce((sum, t) => sum + t.characters, 0), tools, ...(lost.size > 0 ? { missing: lost.size } : {}) };
}

const isTrue = (n: Node | undefined) => n?.kind === "scalar" && n.value === true;
const nameOf = (p: Pick<Place, "pointer">) => String(p.pointer.at(-1) ?? "Root");
