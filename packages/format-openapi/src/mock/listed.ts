/** Answers a GET for a list with what its session has made, in the order it was made (ADR 0011). It doesn't filter, sort or page. */
import type { Like, MockAnswer, MockRequest } from "@apiward/engine";
import { at, mend, mergePatch } from "./json.ts";
import { isGood, warned, type Situation } from "./memory.ts";
import { isObj, type Obj, type Place } from "./place.ts";
import { clean, idAmong, namesIn, parsed, startOf, type Listing } from "./state.ts";
import { descriptionsOf } from "./unknown.ts";

/** Each is checked and written for each request. */
const MOST_LISTED = 1000;
/** Variants of a list that a resource is compared with. */
const MOST_VARIANTS = 10;

export function listed(s: Situation, listing: Listing, path: ReadonlyMap<string, string>, request: MockRequest, like: Like | undefined): MockAnswer {
  const { places, responses, session, wanted } = s;
  const { of, in: where } = listing;
  const all = session.list(startOf(of, namesIn(clean(s.path)).map((name) => path.get(name) ?? "")));
  const items = new Items(s, listing);
  const shown = all.slice(0, MOST_LISTED).flatMap((json) => items.of(parsed(json)) ?? []);
  const fitting = shown.map(({ value }) => value);

  const { status, around } = where.length === 0 ? { status: undefined, around: undefined } : surroundings(s, request, like);
  const schema = responses.schemaOf(status ?? responses.notNew() ?? 200);
  const put = (list: readonly unknown[]) => where.reduceRight<unknown>((value, name) => ({ [name]: value }), list);
  const errorsOf = (value: unknown) => (schema === undefined ? [] : places.schemas.validate(schema, value, "output").filter((e) => e.unchecked !== true));
  // Without the items, as this is asked for each property around them
  const { value: empty, left } = where.length === 0 ? { value: undefined, left: [] } : ended(mergePatch(around, put([])), all.length, (value) => errorsOf(value).length);
  const whole = (list: readonly unknown[]) => (where.length === 0 ? list : mergePatch(empty, put(list)));
  const isTooLong = (list: readonly unknown[]) => errorsOf(whole(list)).some((e) => e.keyword === "maxItems" && e.instancePointer.length === where.length && e.instancePointer.every((key, i) => key === where[i]));
  let list: readonly unknown[] = fitting;
  if (isTooLong(list)) {
    let [fits, over] = [0, list.length];
    while (over - fits > 1) {
      const middle = Math.floor((fits + over) / 2);
      if (isTooLong(fitting.slice(0, middle))) over = middle;
      else fits = middle;
    }
    list = fitting.slice(0, fits);
  }

  const answer = responses.answer(request, { ...wanted, dynamic: false }, { ...(like !== undefined ? { like } : {}), stored: { value: whole(list) } });
  if (!isGood(answer)) return answer;
  const [lost, changed] = [Math.min(all.length, MOST_LISTED) - fitting.length, shown.filter((one) => one.isChanged).length];
  const body = parsed(answer.body);
  const isMadeUp = answer.warnings === undefined && body !== undefined && JSON.stringify(at(body, where)) !== JSON.stringify(list);
  return [
    ...(all.length > MOST_LISTED ? [`The session has ${all.length} resources there, and the mock lists the first ${MOST_LISTED}`] : []),
    ...(list.length < fitting.length ? [`The contract allows ${list.length} items in this list, so the mock leaves out ${fitting.length - list.length}`] : []),
    ...(lost > 0 ? [`${lost} of the resources don't fit the schema of the list, so they aren't in it`] : []),
    ...(changed > 0 ? [`${changed} of the resources have values that don't fit the schema of the list, so they are different there`] : []),
    ...(left.length > 0 ? [`The contract doesn't let the mock say that this is the last page: ${left.slice(0, 5).map((name) => JSON.stringify(name)).join(", ")} may lead to another one`] : []),
    ...(isMadeUp ? ["What the session made doesn't fit the schema of this list, so the list is made up"] : []),
    ...(request.query !== "" && s.check.queryOf(request.query).size > 0 ? ["The mock lists all that the session made: it doesn't filter, sort or page"] : []),
  ].reduce((a, message) => warned(a, message), { ...answer, headers: endedHeaders(answer.headers, all.length) });
}

/** What is around the list: that of an example, or made up. Without either, the answer has only what was made. */
function surroundings({ responses, wanted }: Situation, request: MockRequest, like: Like | undefined): { readonly status?: number; readonly around?: unknown } {
  // JSON, whatever the client takes
  const { accept: _, ...headers } = request.headers;
  for (const dynamic of wanted.dynamic ? [true] : [false, true]) {
    const usual = responses.answer({ ...request, headers }, { ...wanted, dynamic }, like === undefined ? {} : { like });
    if (isGood(usual)) return { status: usual.status, around: parsed(usual.body) };
  }
  return {};
}

interface Item {
  readonly value: unknown;
  readonly isChanged: boolean;
}

/** Resources as a list has them, which can be shorter than what a GET shows. */
class Items {
  private readonly s: Situation;
  private readonly listing: Listing;
  /** What an item can be: all that the schema says together, or that of one variant. */
  private readonly variants: readonly Variant[];

  constructor(s: Situation, listing: Listing) {
    this.s = s;
    this.listing = listing;
    const { items } = listing;
    this.variants = [items, ...(items.length > 1 ? items.slice(0, MOST_VARIANTS).map((one) => [one]) : [])].map((schemas) => new Variant(s, schemas));
  }

  /** Undefined if it can't be in the list. */
  of(whole: unknown): Item | undefined {
    const { wrapper } = this.s.role;
    const shown = this.visible(whole);
    const value = wrapper === undefined || this.listing.isWrapped ? shown : at(shown, [wrapper]);
    if (value === undefined) return undefined;
    const fitting = this.variants.find((v) => v.fits(value));
    if (fitting !== undefined) return { value: fitting.known(value), isChanged: false };
    for (const variant of this.variants) {
      const [own, mended] = [variant.known(value), variant.mended(value)];
      // With another id, it would be another resource
      if (mended !== undefined && this.idOf(own) === this.idOf(mended.value)) return { value: mended.value, isChanged: isChanged(own, mended.value) };
    }
    return undefined;
  }

  /** Without what a GET of the resource hides too. The list may not say that it is hidden. */
  private visible(whole: unknown): unknown {
    const { places, role } = this.s;
    const { shown } = role;
    if (shown === undefined || whole === undefined) return whole;
    return mend(whole, (v) => places.schemas.validate(shown, v, "output").filter((e) => e.keyword === "writeOnly"), () => undefined)?.value;
  }

  private idOf(item: unknown): unknown {
    const { wrapper } = this.s.role;
    const core = this.listing.isWrapped && wrapper !== undefined ? at(item, [wrapper]) : item;
    const id = isObj(core) ? idAmong(this.listing.of, Object.keys(core)) : undefined;
    return id === undefined ? undefined : at(core, [id]);
  }
}

class Variant {
  private readonly s: Situation;
  private readonly schemas: readonly Place[];
  private readonly names: ReadonlySet<string>;
  private readonly open: boolean;
  private made: { readonly value: unknown } | undefined;

  constructor(s: Situation, schemas: readonly Place[]) {
    this.s = s;
    this.schemas = schemas;
    const all = schemas.map((schema) => descriptionsOf(s.places).of(schema));
    this.names = new Set(all.flatMap((d) => [...d.names.keys()]));
    this.open = all.every((d) => d.open);
  }

  /** Only what the list says about a resource. */
  known(value: unknown): unknown {
    return this.open || !isObj(value) ? value : Object.fromEntries(Object.entries(value).filter(([name]) => this.names.has(name)));
  }

  fits(value: unknown): boolean {
    return this.errors(this.known(value)).every((e) => e.unchecked === true);
  }

  mended(value: unknown) {
    return mend(this.known(value), (v) => this.errors(v), () => this.other());
  }

  private errors(value: unknown) {
    return this.schemas.flatMap((schema) => this.s.places.schemas.validate(schema, value, "output"));
  }

  /** What resources lack comes from one that is made up, once for all of them. */
  private other(): unknown {
    const [first] = this.schemas;
    this.made ??= first === undefined ? { value: undefined } : this.s.places.schemas.generate(first, { seed: this.s.wanted.seed, direction: "output", prefer: "generated" });
    return this.made.value;
  }
}

/** Whether something that is in both is different. */
function isChanged(before: unknown, after: unknown): boolean {
  if (typeof before !== "object" || before === null || typeof after !== "object" || after === null) return before !== after;
  if (Array.isArray(before) !== Array.isArray(after) || (Array.isArray(before) && before.length !== (after as unknown as readonly unknown[]).length)) return true;
  return Object.entries(before).some(([key, value]) => Object.hasOwn(after, key) && isChanged(value, (after as Obj)[key]));
}

/** "@odata.nextLink" and "X-Next-Page" are "nextlink" and "nextpage". */
const plainly = (name: string) => name.replace(/[_\-.$@]/g, "").toLowerCase().replace(/^(?:odata|x)/, "");
const COUNT = /^(?:total|count|totalcount|totalitems|totalresults|totalelements|totalrecords|totalsize|numberofelements|resultcount|itemcount)$/;
const PAGES = /^(?:totalpages|totalpagecount|pagecount|pages|lastpage)$/;
const MORE = /^(?:hasmore|hasnext|hasnextpage|hasmoreitems|hasmoreresults|more|istruncated|truncated)$/;
const LAST = /^(?:last|islast|lastpage|islastpage)$/;
const NEXT = /^(?:next(?:page|records?|results?|continuation)?(?:url|uri|link|href|cursor|token|offset|marker|key|number|id)?|continuationtoken)$/;

/** What says that this is the last page, the best first. Undefined leaves it out. */
function lastOf(name: string, old: unknown, count: number): readonly unknown[] {
  const plain = plainly(name);
  // 64-bit numbers are often written as text
  const isText = typeof old === "string" && /^\d{1,20}$/.test(old);
  if ((typeof old === "number" || isText) && (COUNT.test(plain) || PAGES.test(plain))) {
    const number = COUNT.test(plain) ? count : 1;
    return [isText ? String(number) : number];
  }
  if (typeof old === "boolean" && MORE.test(plain)) return [false];
  if (typeof old === "boolean" && LAST.test(plain)) return [true];
  if (Array.isArray(old) && old.some(isNext)) return [old.filter((link) => !isNext(link))];
  return NEXT.test(plain) && old !== null ? [undefined, null, ""] : [];
}

/** One of `{ "links": [{ "rel": "next", "href": … }] }`. */
const isNext = (link: unknown) => isObj(link) && link["rel"] === "next";

/** Deep enough for `{ "meta": { "page": { "total": 3 } } }`. */
const DEEPEST = 3;
const MOST_EDITS = 50;

/** With the number of resources, and without a next page, or a client that follows them would never come to an end. */
function ended(value: unknown, count: number, errorsOf: (value: unknown) => number): { readonly value: unknown; readonly left: readonly string[] } {
  let out = value;
  let errors: number | undefined;
  let edits = MOST_EDITS;
  const left: string[] = [];
  const visit = (here: unknown, path: readonly string[]): void => {
    if (!isObj(here) || path.length > DEEPEST) return;
    for (const [name, old] of Object.entries(here)) {
      const others = lastOf(name, old, count);
      if (others.length === 0) visit(old, [...path, name]);
      let isEnded = others.length === 0;
      for (const other of others) {
        if (edits-- <= 0) break;
        errors ??= errorsOf(out);
        const next = edited(out, [...path, name], other);
        const wrong = errorsOf(next);
        if (wrong > errors) continue;
        [out, errors] = [next, wrong];
        isEnded = true;
        break;
      }
      if (!isEnded && !COUNT.test(plainly(name))) left.push(name);
    }
  };
  visit(value, []);
  return { value: out, left };
}

/** The same with another value there, or without it. */
function edited(value: unknown, [key, ...rest]: readonly string[], put: unknown): unknown {
  return Object.fromEntries(Object.entries(value as Obj).flatMap(([k, v]) => (k !== key ? [[k, v]] : rest.length > 0 ? [[k, edited(v, rest, put)]] : put === undefined ? [] : [[k, put]])));
}

const endedHeaders = (headers: MockAnswer["headers"], count: number) =>
  Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => {
    const plain = plainly(name);
    if (COUNT.test(plain)) return [[name, String(count)]];
    if (PAGES.test(plain)) return [[name, "1"]];
    if (/^(?:true|false)$/i.test(value) && (MORE.test(plain) || LAST.test(plain))) return [[name, String(LAST.test(plain))]];
    const kept = name === "link" ? value.split(/,\s*(?=<)/).filter((link) => !/rel="?next/i.test(link)).join(", ") : value;
    return NEXT.test(plain) || kept === "" ? [] : [[name, kept]];
  }));
