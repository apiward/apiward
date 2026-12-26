/** Answers a GET for a list with what its session has made, in the order it was made (ADR 0011). It doesn't filter, sort or page. */
import type { Like, MockAnswer, MockRequest } from "@apiward/engine";
import { at, mend, mergePatch } from "./json.ts";
import { isGood, warned, type Situation } from "./memory.ts";
import { isObj, type Obj } from "./place.ts";
import { namesIn, parsed, startOf, type Listing } from "./state.ts";
import { descriptionsOf } from "./unknown.ts";

/** Each is checked and written for each request. */
const MOST_LISTED = 1000;

export function listed(s: Situation, { of, in: where, items, isWrapped }: Listing, path: ReadonlyMap<string, string>, request: MockRequest, like: Like | undefined): MockAnswer {
  const { places, responses, role, session, wanted } = s;
  // What is around the list is that of an example, or made up. JSON, whatever the client takes
  const { accept: _, ...headers } = request.headers;
  const usual = responses.answer({ ...request, headers }, wanted, like === undefined ? {} : { like });
  if (!isGood(usual)) return usual;

  const all = session.list(startOf(of, namesIn(s.path).map((name) => path.get(name) ?? "")));
  const { names, open } = described(s, items);
  const known = (value: unknown) => (open || !isObj(value) ? value : Object.fromEntries(Object.entries(value).filter(([name]) => names.has(name))));
  const check = (value: unknown) => items.flatMap((schema) => places.schemas.validate(schema, value, "output"));
  // What a resource lacks comes from one that is made up, once for all of them
  let made: { readonly value: unknown } | undefined;
  const other = () => (made ??= items[0] === undefined ? { value: undefined } : places.schemas.generate(items[0], { seed: wanted.seed, direction: "output", prefer: "generated" })).value;
  const fitting = all.slice(0, MOST_LISTED).flatMap((json) => {
    const whole = parsed(json);
    const value = known(role.wrapper === undefined || isWrapped ? whole : at(whole, [role.wrapper]));
    const mended = mend(value, check, other);
    return mended === undefined ? [] : [mended.value];
  });

  const schema = responses.schemaOf(usual.status);
  const put = (list: readonly unknown[]) => where.reduceRight<unknown>((value, name) => ({ [name]: value }), list);
  const around = parsed(usual.body);
  const errorsOf = (value: unknown) => (schema === undefined ? 0 : places.schemas.validate(schema, value, "output").filter((e) => e.unchecked !== true).length);
  // Without the items, as this is asked for each property around them
  const empty = where.length === 0 ? [] : ended(mergePatch(around, put([])), all.length, errorsOf);
  const answer = responses.answer(request, { ...wanted, dynamic: false }, { ...(like !== undefined ? { like } : {}), stored: { value: where.length === 0 ? fitting : mergePatch(empty, put(fitting)) } });
  if (!isGood(answer)) return answer;
  return [
    ...(all.length > MOST_LISTED ? [`The session has ${all.length} resources there, and the mock lists the first ${MOST_LISTED}`] : []),
    ...(fitting.length < Math.min(all.length, MOST_LISTED) ? [`${Math.min(all.length, MOST_LISTED) - fitting.length} of the resources don't fit the schema of the list, so they aren't in it`] : []),
    ...(request.query !== "" && s.check.queryOf(request.query).size > 0 ? ["The mock lists all that the session made: it doesn't filter, sort or page"] : []),
  ].reduce((a, message) => warned(a, message), { ...answer, headers: endedHeaders(answer.headers, all.length) });
}

function described(s: Situation, schemas: Listing["items"]) {
  const all = schemas.map((schema) => descriptionsOf(s.places).of(schema));
  return { names: new Set(all.flatMap((d) => [...d.names.keys()])), open: all.every((d) => d.open) };
}

const plainly = (name: string) => name.replace(/[_\-.$@]/g, "").toLowerCase();
const COUNT = /^(?:x)?(?:total|count|totalcount|totalitems|totalresults|totalelements|totalrecords|numberofelements|resultcount|itemcount)$/;
const MORE = /^(?:hasmore|hasnext|hasnextpage|more|istruncated|truncated)$/;
const NEXT = /^(?:x)?next(?:page|cursor|pagetoken|token|link|url|uri|offset|marker)?$/;
/** Deep enough for `{ "meta": { "page": { "total": 3 } } }`. */
const DEEPEST = 3;
const MOST_EDITS = 50;

/** With the number of resources, and without a next page, or a client that follows them would never come to an end. */
function ended(value: unknown, count: number, errorsOf: (value: unknown) => number): unknown {
  let out = value;
  let errors: number | undefined;
  let left = MOST_EDITS;
  const visit = (here: unknown, path: readonly string[]): void => {
    if (!isObj(here) || path.length > DEEPEST) return;
    for (const [name, old] of Object.entries(here)) {
      const plain = plainly(name);
      const others: readonly unknown[] = COUNT.test(plain) && typeof old === "number" ? [count] : MORE.test(plain) && typeof old === "boolean" ? [false] : NEXT.test(plain) && old !== null ? [undefined, null, ""] : [];
      if (others.length === 0) visit(old, [...path, name]);
      for (const other of others) {
        if (left-- <= 0) return;
        errors ??= errorsOf(out);
        const next = edited(out, [...path, name], other);
        const wrong = errorsOf(next);
        if (wrong > errors) continue;
        [out, errors] = [next, wrong];
        break;
      }
    }
  };
  visit(value, []);
  return out;
}

/** The same with another value there, or without it. */
function edited(value: unknown, [key, ...rest]: readonly string[], put: unknown): unknown {
  return Object.fromEntries(Object.entries(value as Obj).flatMap(([k, v]) => (k !== key ? [[k, v]] : rest.length > 0 ? [[k, edited(v, rest, put)]] : put === undefined ? [] : [[k, put]])));
}

const endedHeaders = (headers: MockAnswer["headers"], count: number) =>
  Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => (COUNT.test(plainly(name)) ? [[name, String(count)]] : NEXT.test(plainly(name)) || (name === "link" && /rel="?next/i.test(value)) ? [] : [[name, value]])));
