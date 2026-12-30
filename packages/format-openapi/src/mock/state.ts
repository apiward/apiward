/**
 * What a mock with `--state` remembers (ADR 0011): a POST makes a resource, and the operations at the path of that one find,
 * change and delete it. Links in the contract say which path that is, or else the path does: "/orders" and "/orders/{id}".
 */
import type { MockAnswer, MockRequest } from "@apiward/engine";
import { RUNTIME_EXPRESSION } from "../rules/links.ts";
import { at as valueAt, pathOf } from "./json.ts";
import type { RequestCheck } from "./request.ts";
import { isJsonType } from "./response.ts";
import { descriptionsOf } from "./unknown.ts";
import { isObj, step, text, type Obj, type Place, type Places } from "./place.ts";
import { pairsOf, plain } from "./read.ts";
import { headerOf } from "./request.ts";

/** An operation, as far as this has to know it. */
export interface Stateful {
  readonly id?: string;
  readonly method: string;
  readonly path: string;
  readonly place: Place;
  /** Made when it is first asked for. */
  readonly check: RequestCheck;
}

/** How a POST makes a resource. */
export interface Creation {
  /** The path of the resource, such as "/orders/{id}". */
  readonly at: string;
  /** Without one, the value for the last parameter is in the answer. */
  readonly link?: { readonly name: string; readonly values: ReadonlyMap<string, unknown> };
  /** Whether the path is that of the POST and one more name. */
  readonly isBelow: boolean;
  /** The path with values for its names: "/orders/5", or "/orders/;id=5" if the parameter is written like that. */
  readonly address: (values: readonly string[]) => string;
  /** Only if the answer says where the resource is in its `Location`, and nowhere else: what the path has for the id. */
  readonly inLocation?: () => Place | undefined;
}

/** An answer with all that was made at a path. */
export interface Listing {
  /** The path of each, such as "/orders/{id}". */
  readonly of: string;
  /** Where the list is in the answer: nothing for `[…]`, and `["items"]` for `{ "items": […] }`. */
  readonly in: readonly string[];
  readonly items: readonly Place[];
  /** Each is wrapped there too, such as `[{ "data": { … } }]`. */
  readonly isWrapped: boolean;
}

/** What an operation does with resources. */
export interface Role {
  /** Makes something at a path that is remembered, but nobody can tell its id. */
  readonly makesUnknown?: true;
  readonly creates?: Creation;
  /** The path of the resource that it is about. */
  readonly at?: string;
  /** A PUT that can make it, too. */
  readonly puts?: true;
  /** The schema that the resource is shown with. */
  readonly shown?: Place;
  /** The resources that a GET lists. */
  readonly lists?: Listing;
  /** The property that has the resource, such as `data` of `{ "data": { … } }`. */
  readonly wrapper?: string;
}

export const clean = (path: string) => path.split(/[?#]/, 1)[0] as string;
/** Some write "/orders/" and "/orders/{id}/". */
const bare = (path: string) => (path.endsWith("/") ? path.slice(0, -1) : path);
/** Two paths can have other names for the same places. */
const shape = (path: string) => bare(path).replace(/\{[^{}]*\}/g, "{}");
export const namesIn = (path: string): string[] => [...path.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] as string);
const isAt = (a: Place, b: Place | undefined) => b !== undefined && a.uri === b.uri && a.pointer.length === b.pointer.length && a.pointer.every((s, i) => String(s) === String(b.pointer[i]));

const goodOf = (responses: readonly (readonly [string, Place])[]) => responses.filter(([status]) => /^2/.test(status)).sort(([a], [b]) => (a < b ? -1 : 1))[0];

/** Links and responses of all operations together. One of them can stand in many places. */
const MOST_PARTS = 200_000;
/** Lists in one answer that are looked at, and properties of all answers together. */
const MOST_LISTS = 50;
const MOST_NAMES = 300_000;

export function rolesOf(operations: readonly Stateful[], places: Places): Map<Stateful, Role> {
  const byPath = new Map<string, Map<string, Stateful>>();
  const all = new Map<string, Stateful[]>();
  for (const o of operations) {
    const path = clean(o.path);
    const methods = byPath.get(path) ?? new Map<string, Stateful>();
    byPath.set(path, methods);
    if (!methods.has(o.method)) methods.set(o.method, o);
    // Some paths differ only in what comes after "?" or "#"
    const key = `${o.method} ${path}`;
    const same = all.get(key);
    if (same === undefined) all.set(key, [o]);
    else same.push(o);
  }
  const byId = new Map(operations.flatMap((o) => (o.id === undefined ? [] : [[o.id, o] as const])));
  const byPlace = new Map(operations.map((o) => [`${o.place.uri} ${JSON.stringify(o.place.pointer.map(String))}`, o]));
  // The paths with one name more, by the path above them
  const below = new Map<string, string>();
  for (const path of byPath.keys()) {
    const above = /^(.*)\/\{\}$/s.exec(shape(path))?.[1];
    if (above !== undefined && !below.has(above) && byPath.get(path)?.has("GET") === true) below.set(above, path);
  }
  let parts = 0;
  const known = new Map<Stateful, Place | undefined>();
  const resultOf = (o: Stateful | undefined): Place | undefined => {
    if (o === undefined || known.has(o) || parts > MOST_PARTS) return o && known.get(o);
    const responses = places.entries(o.place, "responses");
    parts += responses.length;
    const good = goodOf(responses)?.[1];
    // 2.0 has the schema in the response itself
    const media = good && (places.entries(good, "content").find(([type]) => isJsonType(type))?.[1] ?? good);
    const schema = media && places.at(media, "schema");
    known.set(o, schema);
    return schema;
  };

  /** Whether a schema has a property for the id of what is at this path. */
  const hasId = (path: string, schema: Place | undefined) => schema !== undefined && [...descriptionsOf(places).of(schema).names].some(([name, all]) => idAmong(path, [name]) !== undefined || (isWrapper(path, name) && all.some((s) => idAmong(path, [...descriptionsOf(places).of(s).names.keys()]) !== undefined)));
  const addressAt = (path: string) => (values: readonly string[]) => {
    const [target] = byPath.get(path)?.values() ?? [];
    let i = 0;
    return path.replace(/\{([^{}]*)\}/g, (_, name: string) => {
      const style = text(target?.check.parameters.find((p) => p.in === "path" && p.name === name)?.place, "style");
      return `${style === "matrix" ? `;${encodeURIComponent(name)}=` : style === "label" ? "." : ""}${encodeURIComponent((values[i++] ?? "").toWellFormed())}`;
    });
  };
  /** What the last name of a path can be. */
  const idSchemaAt = (path: string) => () => {
    const [target] = byPath.get(path)?.values() ?? [];
    const parameter = target?.check.parameters.find((p) => p.in === "path" && p.name === namesIn(path).at(-1));
    return parameter && target?.check.schemaOf(parameter);
  };
  /** Whether the answer has one. That of a 202 leads to what is still to be done. */
  const hasLocation = (responses: readonly (readonly [string, Place])[]) => {
    const [status, good] = goodOf(responses) ?? [];
    return good !== undefined && status !== "202" && places.entries(good, "headers").some(([name]) => name.toLowerCase() === "location");
  };

  const creationOf = (post: Stateful): Creation | undefined => {
    const from = clean(post.path);
    if (parts > MOST_PARTS) return undefined;
    const responses = places.entries(post.place, "responses");
    const links = responses.filter(([status]) => /^2/.test(status)).flatMap(([, response]) => places.entries(response, "links"));
    parts += responses.length + links.length;
    const own = resultOf(post);
    let other: Creation | undefined;
    let first: Creation | undefined;
    for (const [name, link] of links) {
      const [id, ref] = [text(link, "operationId"), text(link, "operationRef")];
      const place = ref === undefined ? undefined : places.resolve(link.uri, ref);
      const target = id !== undefined ? byId.get(id) : place && byPlace.get(`${place.uri} ${JSON.stringify(place.pointer.map(String))}`);
      if (target === undefined || target.method === "POST") continue;
      const at = clean(target.path);
      const names = namesIn(at);
      // A POST below the resource does something with it, and makes none
      if (names.length === 0 || shape(from) === shape(at) || shape(from).startsWith(`${shape(at)}/`)) continue;
      const values = new Map<string, unknown>();
      for (const [key, value] of Object.entries((step(link, "parameters")?.value ?? {}) as Obj)) values.set(key.startsWith("path.") ? key.slice(5) : key, value);
      const creation = { at, link: { name, values }, isBelow: below.get(shape(from)) === at, address: addressAt(at) };
      if (creation.isBelow) {
        // One with `parentId` leads to another resource at the same path
        if (isOwn(creation, names.at(-1) as string)) return creation;
        first ??= creation;
        continue;
      }
      // Another link of an order can lead to its customer, whom the POST doesn't make
      const theirs = resultOf(byPath.get(at)?.get("GET"));
      if (own !== undefined && isAt(own, theirs)) other ??= creation;
    }
    const at = below.get(shape(from));
    if (at === undefined) return first ?? other;
    const creation = { at, isBelow: true, address: addressAt(at) };
    if (hasId(at, own)) return creation;
    return first ?? other ?? (hasLocation(responses) ? { ...creation, inLocation: idSchemaAt(at) } : undefined);
  };

  /** The properties of a schema, and whether each is an object with properties itself. */
  const propertiesOf = (schema: Place) => new Map([...descriptionsOf(places).of(schema).names].map(([name, all]) => [name, () => all.some((s) => descriptionsOf(places).of(s).names.size > 0)]));

  let looked = 0;
  /** The list in an answer whose items are like the resource. */
  const listingIn = (schema: Place | undefined, of: string, { shown, wrapper }: Pick<Role, "shown" | "wrapper">): Listing | undefined => {
    if (schema === undefined || looked > MOST_NAMES) return undefined;
    const described = descriptionsOf(places);
    const names = (all: readonly Place[]) => {
      // Many lists can have items of the same schema, which is only described once
      const found = new Set(all.flatMap((s) => [...described.of(places.at(s) ?? s).names.keys()]));
      looked += found.size;
      return found;
    };
    const core = shown === undefined ? [] : wrapper === undefined ? [shown] : (described.of(shown).names.get(wrapper) ?? []);
    const [own, id] = [names(core), idAmong(of, [...names(core)])];
    const likeIt = (path: readonly string[], items: readonly Place[]): Listing | undefined => {
      const has = names(items);
      if (id !== undefined ? has.has(id) : has.size > 0 && [...has].every((name) => own.has(name))) return { of, in: path, items, isWrapped: false };
      return wrapper !== undefined && has.has(wrapper) ? { of, in: path, items, isWrapped: true } : undefined;
    };
    /** Of several, the one with the most that the resource has: `errors` can have ids too. */
    const best = (found: readonly Listing[]) => {
      const score = ({ items }: Listing) => [...names(items)].filter((name) => own.has(name)).length;
      return found.reduce<Listing | undefined>((a, b) => (a !== undefined && score(a) >= score(b) ? a : b), undefined);
    };
    const { items, names: top } = described.of(schema);
    if (items.length > 0) return likeIt([], items);
    const inside = (all: ReadonlyMap<string, readonly Place[]>, above: readonly string[]) => {
      looked += all.size;
      const lists = [...all].flatMap(([name, own]) => {
        const found = own.flatMap((s) => described.of(places.at(s) ?? s).items);
        return found.length > 0 ? [{ name, found }] : [];
      });
      return lists.slice(0, MOST_LISTS).flatMap(({ name, found }) => likeIt([...above, name], found) ?? []);
    };
    // `{ "items": […] }`, or `{ "data": { "items": […] } }`
    return best([...inside(top, []), ...[...top].filter(([name]) => WRAPPER.test(name) || name === "_embedded").flatMap(([name, own]) => own.flatMap((s) => inside(described.of(s).names, [name])))]);
  };

  const roles = new Map<Stateful, Role>();
  const posts = operations.filter((o) => o.method === "POST");
  const creations = posts.flatMap((post) => {
    const creates = creationOf(post);
    return creates === undefined ? [] : [{ post, creates }];
  });
  const made = new Map(creations.map(({ creates }) => [creates.at, creates]));
  const shownAt = (path: string): Pick<Role, "shown" | "wrapper"> => {
    const schema = resultOf(byPath.get(path)?.get("GET"));
    if (schema === undefined) return {};
    const wrapper = wrapperIn(path, propertiesOf(schema), made.get(path));
    return { shown: schema, ...(wrapper !== undefined ? { wrapper } : {}) };
  };
  for (const { post, creates } of creations) roles.set(post, { creates, ...shownAt(creates.at) });
  for (const [path, methods] of byPath) {
    const put = methods.get("PUT");
    const documented = put !== undefined && step(places.at(put.place, "responses") ?? put.place, "201") !== undefined;
    // "/settings" is always there, but "/mocks/{name}" is only there once someone has put it
    // The contract can want another address in a Location, so that may make none
    const isMade = made.has(path) && made.get(path)?.inLocation === undefined;
    const puts = put !== undefined && methods.has("GET") && bare(path).endsWith("}") && (documented || !isMade);
    if (!made.has(path) && !puts) continue;
    const shown = shownAt(path);
    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE"]) for (const o of all.get(`${method} ${path}`) ?? []) roles.set(o, { at: path, ...shown, ...(method === "PUT" && puts ? { puts } : {}) });
  }
  // What was made can be in a list, too
  const listsOf = new Map<string, string>();
  for (const [o, { creates, at, puts }] of roles) {
    const path = creates?.at ?? (puts === true ? at : undefined);
    const above = path === undefined ? undefined : /^(.*)\/\{\}$/s.exec(shape(path))?.[1];
    if (path !== undefined && above !== undefined && (!listsOf.has(above) || o.method === "POST")) listsOf.set(above, path);
  }
  const listings = new Map<string, Listing | undefined>();
  for (const o of operations) {
    const of = o.method === "GET" || o.method === "HEAD" ? listsOf.get(shape(clean(o.path))) : undefined;
    if (of === undefined || roles.has(o)) continue;
    const from = clean(o.path);
    if (!listings.has(from)) listings.set(from, listingIn(resultOf(byPath.get(from)?.get("GET") ?? o), of, shownAt(of)));
    const lists = listings.get(from);
    if (lists !== undefined) roles.set(o, { lists, ...shownAt(of) });
  }
  for (const post of posts) {
    const at = below.get(shape(clean(post.path)));
    const get = at === undefined ? undefined : byPath.get(at)?.get("GET");
    if (!roles.has(post) && get !== undefined && roles.has(get)) roles.set(post, { makesUnknown: true });
  }
  return roles;
}

/** Where a resource is, in a session. */
export const keyOf = (path: string, values: readonly string[]): string => JSON.stringify([path, ...values]);

/** How the keys of all resources start that are below the same ones. */
export const startOf = (path: string, values: readonly string[]): string => `${keyOf(path, values).slice(0, -1)},`;

export interface Made {
  readonly request: MockRequest;
  readonly method: string;
  /** As plain text. */
  readonly path: ReadonlyMap<string, string>;
  readonly answer: Pick<MockAnswer, "status" | "headers">;
  /** Its body as JSON. */
  readonly value: unknown;
  /** The body of the request. */
  readonly sent: unknown;
  readonly query: ReturnType<typeof pairsOf>;
}

/** Of a text with expressions in it, and pointers into one answer. */
const LONGEST_TEXT = 2000;
const MOST_SLOTS = 20;

/** A part of the answer that has the id of the resource. */
export type Slot = { readonly path: readonly string[] } | { readonly header: string };

export function slotsOf(creation: Creation, value: unknown): Slot[] {
  if (creation.link !== undefined) return slotsIn(creation.link.values.get(namesIn(creation.at).at(-1) as string)).slice(0, MOST_SLOTS);
  const path = idPathIn(creation.at, value);
  return path === undefined ? [] : [{ path }];
}

/** Where the id is in an answer, also in a wrapper. */
function idPathIn(path: string, value: unknown): readonly string[] | undefined {
  if (!isObj(value)) return undefined;
  const own = idAmong(path, Object.keys(value));
  if (own !== undefined) return [own];
  for (const [name, inner] of Object.entries(value)) {
    const id = isWrapper(path, name) && isObj(inner) ? idAmong(path, Object.keys(inner)) : undefined;
    if (id !== undefined) return [name, id];
  }
  return undefined;
}

const slotsIn = (written: unknown): Slot[] =>
  typeof written !== "string" ? [] : [...written.slice(0, LONGEST_TEXT).matchAll(/\$response\.(?:body#(\/[^{}]*)|header\.([^{}]*))/g)].map(([, pointer, header]) => (pointer !== undefined ? { path: pathOf(pointer) } : { header: (header as string).toLowerCase() }));

const WRAPPER = /^(?:data|result|item|payload)$/i;

/** An order without an id can have a customer with one, but `data` or `order` at "/orders/{id}" is the order. */
function wrapperIn(path: string, properties: ReadonlyMap<string, () => boolean>, creation: Creation | undefined): string | undefined {
  const names = [...properties.keys()];
  const [slot] = creation === undefined ? [] : slotsOf(creation, undefined);
  if (slot !== undefined && "path" in slot && names.includes(slot.path[0] as string)) return slot.path.length === 2 ? slot.path[0] : undefined;
  if (idAmong(path, names) !== undefined) return undefined;
  return names.find((name) => isWrapper(path, name) && properties.get(name)?.() === true);
}

/** "companies" and `company` differ at the end. */
const isWrapper = (path: string, name: string) => WRAPPER.test(name) || (name.length > 3 && plainly(bare(path).split("/").at(-2) ?? "").startsWith(plainly(name).slice(0, -1)));

const plainly = (s: string) => s.replace(/[_\-.]/g, "").toLowerCase();
const isOwn = ({ link }: Creation, name: string) => slotsIn(link?.values.get(name)).some((s) => "path" in s && ["id", plainly(name)].includes(plainly(s.path.at(-1) ?? "")));

/** The property with the last name of a path. `orderId` can be `order_id`, or only `id`. */
export function idAmong(path: string, names: readonly string[]): string | undefined {
  const wanted = plainly(namesIn(path).at(-1) ?? "");
  return names.find((n) => plainly(n) === wanted) ?? names.find((n) => plainly(n) === "id");
}

/** Whether `id` is what a path means with its last name, such as `orderId`. For `user` it can be something else. */
export const meansId = (path: string): boolean => /id$/i.test(plainly(namesIn(path).at(-1) ?? ""));

/** The values for the path of the resource, or the name of the one that can't be found. */
export function valuesFor(creation: Creation, made: Made): readonly string[] | { readonly lost: string } {
  const out: string[] = [];
  const names = namesIn(creation.at);
  for (const [i, name] of names.entries()) {
    const written = creation.link?.values.get(name);
    const found = written !== undefined ? evaluate(written, made) : i === names.length - 1 && creation.link === undefined ? textOf(ownOf(creation.at, made.value)) : (made.path.get(name) ?? (creation.isBelow ? [...made.path.values()][i] : undefined));
    if (found === undefined || found === "") return { lost: name };
    out.push(found);
  }
  return out;
}

const ownOf = (path: string, value: unknown) => {
  const at = idPathIn(path, value);
  return at === undefined ? undefined : valueAt(value, at);
};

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
    return textOf(source === "body" ? body : valueAt(body, pathOf(source.slice(source.indexOf("#") + 1))));
  }
  if (from !== "request") return undefined;
  if (source.startsWith("path.")) return path.get(name);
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
