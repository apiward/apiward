/**
 * What a mock with `--state` remembers (ADR 0011): a POST makes a resource, and the operations at the path of that one find,
 * change and delete it. Links in the contract say which path that is, or else the path does: "/orders" and "/orders/{id}".
 */
import type { MockAnswer, MockIssue, MockRequest } from "@apiward/engine";
import { RUNTIME_EXPRESSION } from "../rules/links.ts";
import { at as valueAt } from "./json.ts";
import { isObj, step, text, type Obj, type Place, type Places } from "./place.ts";
import { pairsOf, plain } from "./read.ts";
import { headerOf } from "./request.ts";
import { decoded } from "./route.ts";

/** An operation, as far as this has to know it. */
export interface Stateful {
  readonly id?: string;
  readonly method: string;
  readonly path: string;
  readonly place: Place;
}

/** How a POST makes a resource. */
export interface Creation {
  /** The path of the resource, such as "/orders/{id}". */
  readonly at: string;
  /** Without one, the value for the last parameter is in the answer. */
  readonly link?: { readonly name: string; readonly values: ReadonlyMap<string, unknown> };
  /** Whether the path is that of the POST and one more name. */
  readonly isBelow: boolean;
}

/** What an operation does with resources. */
export interface Role {
  readonly creates?: Creation;
  /** The path of the resource that it is about. */
  readonly at?: string;
  /** A PUT that can make it, too. */
  readonly puts?: true;
  /** The operation that shows the resource. */
  readonly shown?: Place;
}

const clean = (path: string) => path.split(/[?#]/, 1)[0] as string;
export const namesIn = (path: string): string[] => [...path.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] as string);
const isAt = (a: Place, b: Place | undefined) => b !== undefined && a.uri === b.uri && a.pointer.length === b.pointer.length && a.pointer.every((s, i) => String(s) === String(b.pointer[i]));

export function rolesOf(operations: readonly Stateful[], places: Places): Map<Stateful, Role> {
  const byPath = new Map<string, Map<string, Stateful>>();
  for (const o of operations) {
    const path = clean(o.path);
    const methods = byPath.get(path) ?? new Map<string, Stateful>();
    byPath.set(path, methods);
    if (!methods.has(o.method)) methods.set(o.method, o);
  }
  const byId = new Map(operations.flatMap((o) => (o.id === undefined ? [] : [[o.id, o] as const])));
  const byPlace = new Map(operations.map((o) => [`${o.place.uri} ${JSON.stringify(o.place.pointer.map(String))}`, o]));
  // The paths with one name more, by the path above them
  const below = new Map<string, string>();
  for (const path of byPath.keys()) {
    const above = /^(.*)\/\{[^{}/]*\}$/s.exec(path)?.[1];
    if (above !== undefined && !below.has(above) && byPath.get(path)?.has("GET") === true) below.set(above, path);
  }
  const resultOf = (o: Stateful | undefined) => {
    const good = o === undefined ? undefined : places.entries(o.place, "responses").find(([status]) => /^2/.test(status))?.[1];
    const schema = good && (places.entries(good, "content")[0]?.[1] ?? good);
    return schema && places.at(schema, "schema");
  };

  const creationOf = (post: Stateful): Creation | undefined => {
    const from = clean(post.path);
    const links = places.entries(post.place, "responses").filter(([status]) => /^2/.test(status)).flatMap(([, response]) => places.entries(response, "links"));
    const own = resultOf(post);
    let other: Creation | undefined;
    for (const [name, link] of links) {
      const [id, ref] = [text(link, "operationId"), text(link, "operationRef")];
      const place = ref === undefined ? undefined : places.resolve(link.uri, ref);
      const target = id !== undefined ? byId.get(id) : place && byPlace.get(`${place.uri} ${JSON.stringify(place.pointer.map(String))}`);
      if (target === undefined || target.method === "POST") continue;
      const at = clean(target.path);
      const names = namesIn(at);
      // A POST below the resource does something with it, and makes none
      if (names.length === 0 || from === at || from.startsWith(`${at}/`)) continue;
      const values = new Map<string, unknown>();
      for (const [key, value] of Object.entries((step(link, "parameters")?.value ?? {}) as Obj)) values.set(key.startsWith("path.") ? key.slice(5) : key, value);
      const creation = { at, link: { name, values }, isBelow: below.get(from) === at };
      if (creation.isBelow) return creation;
      // Another link of an order can lead to its customer, whom the POST doesn't make
      const theirs = resultOf(byPath.get(at)?.get("GET"));
      if (own !== undefined && isAt(own, theirs)) other ??= creation;
    }
    const at = below.get(from);
    return other ?? (at === undefined ? undefined : { at, isBelow: true });
  };

  const roles = new Map<Stateful, Role>();
  const made = new Set<string>();
  for (const [, methods] of byPath) {
    const post = methods.get("POST");
    const creates = post && creationOf(post);
    if (post === undefined || creates === undefined) continue;
    roles.set(post, { creates, ...shownAt(creates.at) });
    made.add(creates.at);
  }
  function shownAt(path: string): Pick<Role, "shown"> {
    const get = byPath.get(path)?.get("GET");
    return get === undefined ? {} : { shown: get.place };
  }
  for (const [path, methods] of byPath) {
    const put = methods.get("PUT");
    const documented = put !== undefined && step(places.at(put.place, "responses") ?? put.place, "201") !== undefined;
    // "/settings" is always there, but "/mocks/{name}" is only there once someone has put it
    const puts = put !== undefined && methods.has("GET") && path.endsWith("}") && (documented || !made.has(path));
    if (!made.has(path) && !puts) continue;
    for (const [method, o] of methods) if (["GET", "PUT", "PATCH", "DELETE"].includes(method)) roles.set(o, { at: path, ...shownAt(path), ...(method === "PUT" && puts ? { puts } : {}) });
  }
  return roles;
}

/** Where a resource is, in a session. */
export const keyOf = (path: string, values: readonly string[]): string => JSON.stringify([path, ...values]);

export interface Made {
  readonly request: MockRequest;
  readonly method: string;
  readonly path: ReadonlyMap<string, string>;
  readonly answer: MockAnswer;
  /** Its body as JSON. */
  readonly value: unknown;
  /** The body of the request. */
  readonly sent: unknown;
  readonly query: ReturnType<typeof pairsOf>;
}

/** Of a text with expressions in it, and pointers into one answer. */
const LONGEST_TEXT = 2000;
const MOST_POINTERS = 20;

/** The pointers into the answer that tell where the resource is. */
export function pointersOf(creation: Creation, value: unknown): string[] {
  if (creation.link !== undefined) return [...creation.link.values.values()].flatMap((v) => (typeof v === "string" ? [...v.slice(0, LONGEST_TEXT).matchAll(/\$response\.body#(\/[^{}]*)/g)].map((m) => m[1] as string) : [])).slice(0, MOST_POINTERS);
  const name = nameOf(creation, value);
  return name === undefined ? [] : [`/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`];
}

/** `orderId` can be `order_id` in the answer, or only `id`. */
function nameOf({ at }: Creation, value: unknown): string | undefined {
  if (!isObj(value)) return undefined;
  const plainly = (s: string) => s.replace(/[_\-.]/g, "").toLowerCase();
  const wanted = plainly(namesIn(at).at(-1) ?? "");
  const names = Object.keys(value);
  return names.find((n) => plainly(n) === wanted) ?? names.find((n) => plainly(n) === "id");
}

/** The values for the path of the resource, or the name of the one that can't be found. */
export function valuesFor(creation: Creation, made: Made): readonly string[] | { readonly lost: string } {
  const out: string[] = [];
  const names = namesIn(creation.at);
  for (const [i, name] of names.entries()) {
    const written = creation.link?.values.get(name);
    const found = written !== undefined ? evaluate(written, made) : i === names.length - 1 && creation.link === undefined ? textOf(valueAt(made.value, pointersOf(creation, made.value)[0])) : made.path.get(name) === undefined ? undefined : decoded(made.path.get(name) as string);
    if (found === undefined || found === "") return { lost: name };
    out.push(found);
  }
  return out;
}

const textOf = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined);

/** A constant, `$response.body#/id`, or text with `{$response.body#/id}` in it. */
function evaluate(written: unknown, made: Made): string | undefined {
  if (typeof written !== "string") return textOf(written);
  if (written.length > LONGEST_TEXT) return undefined;
  if (written.startsWith("$")) return expression(written, made);
  let lost = false;
  const out = written.replace(/\{(\$[^{}]*)\}/g, (_, e: string) => {
    const value = expression(e, made);
    lost ||= value === undefined;
    return value ?? "";
  });
  return lost ? undefined : out;
}

function expression(e: string, { request, method, path, answer, value, sent, query }: Made): string | undefined {
  if (!RUNTIME_EXPRESSION.test(e)) return undefined;
  if (e === "$method") return method;
  if (e === "$statusCode") return String(answer.status);
  if (e === "$url") return undefined; // nobody knows by which address the client came
  const [, from, source = ""] = /^\$(request|response)\.(.*)$/s.exec(e) ?? [];
  const name = source.slice(source.indexOf(".") + 1);
  if (source.startsWith("header.")) return headerOf(from === "request" ? request.headers : answer.headers, name);
  if (source.startsWith("body")) {
    const body = from === "response" ? value : sent;
    return textOf(source === "body" ? body : valueAt(body, source.slice(source.indexOf("#") + 1)));
  }
  if (from !== "request") return undefined;
  if (source.startsWith("path.")) return path.has(name) ? decoded(path.get(name) as string) : undefined;
  const given = query.find(([n]) => n === name)?.[1];
  return given === undefined ? undefined : plain(given);
}

export function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export const about = (message: string, where = "response"): MockIssue => ({ ruleId: "mock/state", severity: "warn", in: where, message });

