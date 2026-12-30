/** Rules about operations that answer with a list. */
import { get, isArray, isString, LIMITS, words, type Node } from "@apiward/engine";
import { child, entries, text, type Place } from "../kong/api.ts";
import { MOST_PARTS, type Operation, type Api, type Answer, rule, targetOf, unseen, report, remember, asker, type Schemas, schemaFinder, partsIn, perList, responses, simple, isFalse, parameterFinder, fixed, nameOf } from "./api.ts";

/** Names of the property with the list, in an answer that has more than the list. */
const LISTS = new Set(["data", "items", "results", "values", "records", "entries", "list", "content", "elements", "rows", "hits", "matches"]);

/** Schemas that are a list, or can be one. */
function listAsker(api: Api): (p: Place) => Answer {
  return asker(api, ({ node }) => {
    const type = get(node, "type");
    return text(type) === "array" || (isArray(type) && type.items.some((t) => text(t) === "array")) || (type === undefined && get(node, "items") !== undefined);
  });
}

/** Lists that an answer can have next to the one that it is about. */
const BESIDE_LIST = new Set(["errors", "warnings", "links"]);

/**
 * Whether these schemas of an answer have a list that `is` accepts: by itself, as the property that has the results, or with the
 * name of what the path is about. If the operation has a parameter for where a page starts, the only list in its answer is the one, whatever its name.
 */
function listFinder(api: Api, is: (p: Place) => boolean): (o: Operation, all: Schemas) => boolean {
  const at = (p: Place, name: string, node: Node): Place => ({ doc: p.doc, pointer: [...p.pointer, "properties", name], node });
  const inside = asker(api, (p) => entries(get(p.node, "properties")).some((e) => LISTS.has(simple(e.key)) && is(at(p, e.key, e.value))));
  const direct = perList((all) => all.some((s) => is(s) || inside(s) === true));
  // `locations` in `GET /locations`
  const names = remember((p) => new Set(entries(get(p.node, "properties")).filter((e) => is(at(p, e.key, e.value))).map((e) => simple(e.key))));
  const partsOf = perList((all) => partsIn(api, all));
  const isList = listAsker(api);
  const hasPages = pagesAsker(api);
  const hasListInside = asker(api, (p) => entries(get(p.node, "properties")).some((e) => isList(at(p, e.key, e.value)) !== false));
  /** Lists, and objects with one in them, which can be the page: `{ result: { items: [] }, messages: [] }`. The first two, which is enough to know that there isn't only one. Thousands of operations can share a schema with thousands of fields. */
  const listsOf = remember((p) => {
    const found: { readonly key: string; readonly place: Place }[] = [];
    for (const e of entries(get(p.node, "properties"))) {
      const place = at(p, e.key, e.value);
      if (!BESIDE_LIST.has(simple(e.key)) && (isList(place) !== false || hasListInside(place) !== false) && found.push({ key: e.key, place }) > 1) break;
    }
    return found;
  });
  const only = perList((all) => {
    const found = new Map<string, Place[]>();
    const parts = partsOf(all);
    // What can't be read can have another list
    if (parts.length >= MOST_PARTS || parts.some((p) => ["oneOf", "anyOf", "$dynamicRef"].some((k) => get(p.node, k) !== undefined) || (isString(get(p.node, "$ref")) && targetOf(api, p) === undefined))) return false;
    for (const p of parts) {
      // With an `id`, it is one thing that has a list in it
      if (get(get(p.node, "properties"), "id") !== undefined) return false;
      for (const { key, place } of listsOf(p)) {
        const known = found.get(key);
        if (known === undefined) found.set(key, [place]);
        else known.push(place);
        if (found.size > 1) return false;
      }
    }
    // Each part of an `allOf` can say something about the same property
    return [...found.values()].some((places) => places.every(is));
  });
  return (o, all) => direct(all) || (o.last.size > 0 && partsOf(all).some((p) => [...o.last].some((name) => names(p).has(name)))) || (hasPages(o) && only(all));
}

export const listHasLimit = rule(
  "list-has-limit",
  "design",
  "info",
  "Everything that an operation answers goes into the context of an agent. A list without a limit can fill it, which is slow and expensive, or fails.",
  "Add a query parameter `limit` with a `maximum`, and a `default` for requests without it. If the list is always short, say so with `maxItems`.",
  (api) => {
    const find = parameterFinder(api, (p) => text(get(p, "in")) === "query" && LIMITS.has(simple(text(get(p, "name")) ?? "")));
    const isNumber = (n: Node) => n.kind === "scalar" && n.value !== null && typeof n.value !== "boolean" && String(n.value).trim() !== "" && Number.isFinite(Number(n.value));
    const hasMaximum = asker(api, ({ node }) => ["maximum", "exclusiveMaximum"].some((k) => get(node, k) !== undefined && !isFalse(get(node, k))) || (fixed(node).length > 0 && fixed(node).every(isNumber)));
    // `$count` of OData asks for the total
    const isOther = asker(api, ({ node }) => /^(?:boolean|string|array|object)$/.test(text(get(node, "type")) ?? ""));
    const isList = listAsker(api);
    const isShort = asker(api, ({ node }) => get(node, "maxItems") !== undefined);
    const isLong = listFinder(api, (p) => isList(p) === true && isShort(p) === false);
    const schemas = schemaFinder(api, "response");
    const isNew = unseen();
    for (const o of api.uses) {
      if (o.method !== "GET" || !responses(api, o, /^2..$/).some((r) => isLong(o, schemas(o, r)))) continue;
      const { places, unknown } = find(o);
      const limits = places.map((at) => ({ at, schema: api.family === "2.0" ? at : child(at, "schema") })).filter(({ schema }) => schema === undefined || hasMaximum(schema) === true || isOther(schema) !== true);
      if (unknown || limits.some(({ schema }) => schema === undefined || hasMaximum(schema) !== false)) continue;
      const [limit] = limits;
      if (limit === undefined) report(api, o, "This answers with a list, and has no `limit` parameter or `maxItems`");
      else if (isNew(limit.at)) report(api, limit.at, `"${text(get(limit.at.node, "name"))}" has no \`maximum\`, so an agent can ask for any number`);
    }
  },
);

/** Where a page starts. */
const POSITIONS = new Set(["cursor", "page", "pagenumber", "pagenum", "pageno", "pageindex", "offset", "skip", "after", "startingafter", "startafter", "endingbefore", "pagetoken", "pagecursor", "nexttoken", "nextpagetoken", "nextcursor", "continuationtoken", "marker", "startindex", "startat"]);
const MORE = /hasmore|^more|cursor|continuation|truncated|^links?$|^pages$|^pagecount$|^(?:is)?lastpage$|^islast$|^(?:items?|results?|records?)?count$|^contentrange$/;
/** Not `nextPaymentDate`. */
const NEXT = /next(?:$|page|cursor|token|link|ur[il]|href|offset|marker|key|start|index|skip|batch|results?$|records?$|items?$|set$|id$)/;
/** How many there are, such as `total`, `x-total-count` and `itemsRemaining`, and not `subtotal`. */
const TOTAL = /^(.*?)(?:total|remaining)(.*)$/;
/** In a field: `orderTotal` is a sum. A header isn't. */
const BEFORE_TOTAL = /^(?:x|num|number|numberof|items?|results?|records?|elements?|pages?|count|query|list|estimated|approx|approximate|overall)?$/;
const COUNTED = /^(?:$|count|number|size|hits|found|available|matches|matched|matching|in|of|(?:item|result|record|page|element|row|entry|object)(?:s|count)?$)/;
/** Sums and times end with an "s" too, as in `totalSales`, and `totalOrders` is a number of them. */
const NOT_COUNTED = /(?:amount|price|cost|fee|balance|charge|payment|tax(?:e)?|sale|earning|saving|discount|refund|credit|debit|point|second|minute|hour|day|byte|buy|spent)s$/;

/** Says that there is more, or how much there is. */
function saysMoreBy(name: string, isHeader = false): boolean {
  const s = simple(name);
  if (MORE.test(s) || NEXT.test(s)) return true;
  const [, before = "", rest] = TOTAL.exec(s) ?? [];
  if (rest === undefined || /(?:sub|grand)$/.test(before)) return false;
  if (rest.endsWith("count") && !/(?:dis|ac)count$/.test(rest)) return true;
  return (isHeader || BEFORE_TOTAL.test(before)) && (COUNTED.test(rest) || (rest.endsWith("s") && !NOT_COUNTED.test(rest)));
}

/** What can have it, one level down. */
const ABOUT_PAGE = new Set(["meta", "metadata", "responsemetadata", "pagination", "paging", "page", "pageinfo", "pageinformation", "paginator"]);

/** Whether a parameter says where a page starts. `after` can also be a date to search from. */
function positionAsker(api: Api): (p: Place) => boolean {
  const isDate = asker(api, ({ node }) => /^date/.test(text(get(node, "format")) ?? ""));
  return remember((p) => {
    if (!POSITIONS.has(simple(nameOf(p)))) return false;
    const schema = api.family === "2.0" ? p : child(p, "schema");
    return schema === undefined || isDate(schema) === false;
  });
}

/** Whether an operation has a query parameter for where a page starts. */
function pagesAsker(api: Api): (o: Operation) => boolean {
  const isPosition = positionAsker(api);
  const find = parameterFinder(api, (p) => text(get(p, "in")) === "query" && POSITIONS.has(simple(text(get(p, "name")) ?? "")));
  return (o) => find(o).places.some(isPosition);
}

export const pageSaysMore = rule(
  "page-says-more",
  "design",
  "info",
  "An agent often takes the first page for the whole list, and then adds up or reports a part of it. Only the answer can tell it that there is more.",
  "Add a property such as `next_cursor` or `has_more` to the answer, or describe the `Link` header if the API sends one.",
  (api) => {
    const hasPages = pagesAsker(api);
    const isList = listAsker(api);
    const hasList = listFinder(api, (p) => isList(p) === true);
    const schemas = schemaFinder(api, "response");
    const field = (p: Place, name: string, node: Node): Place => ({ doc: p.doc, pointer: [...p.pointer, "properties", name], node });
    /** Nothing says what is in it. */
    const isOpen = ({ node }: Place) => !["$ref", "$dynamicRef", "properties", "allOf", "oneOf", "anyOf"].some((k) => get(node, k) !== undefined);
    const saysMore = asker(api, ({ node }) => entries(get(node, "properties")).some((e) => saysMoreBy(e.key)));
    const inside = asker(api, (p) => {
      const answers = entries(get(p.node, "properties")).filter((e) => ABOUT_PAGE.has(simple(e.key))).map((e): Answer => { const at = field(p, e.key, e.value); return isOpen(at) ? undefined : saysMore(at); });
      return answers.includes(true) ? true : answers.includes(undefined) ? undefined : false;
    });
    const tells = perList((all) => all.some((s) => saysMore(s) !== false || inside(s) !== false));
    const inHeaders = remember(({ node }) => entries(get(node, "headers")).some((e) => saysMoreBy(e.key, true) && !/rate|quota/.test(simple(e.key))));
    for (const o of api.uses) {
      if (o.method !== "GET") continue;
      if (!hasPages(o)) continue;
      const pages = responses(api, o, /^2..$/).filter((r) => hasList(o, schemas(o, r)));
      if (pages.length > 0 && pages.every((r) => !inHeaders(r) && !tells(schemas(o, r)))) report(api, o, "This answers with a page of a list, and nothing in the answer says whether there is more");
    }
  },
);

/** How the answer looks, and not what is in it. */
const LOOKS = new Set(["sort", "order", "dir", "direction", "sortdirection", "sortorder", "orderby", "sortby", "ordering", "field", "fields", "fieldmask", "select", "format", "view", "locale", "lang", "language", "timezone", "tz", "pretty", "prettyprint", "alt", "callback", "version", "apiversion", "key", "apikey", "accesstoken", "before", "last", "total"]);

/** Such as `include_total` or `with_counts`, but not `within` or `show_id`. */
function saysWhatToShow(name: string): boolean {
  const all = words(name);
  return /^(?:includes?|with|expand|embed|show)$/.test(all[0] ?? "") && !(all.length > 1 && /^ids?$/.test(all.at(-1) ?? ""));
}

export const listCanBeNarrowed = rule(
  "list-can-be-narrowed",
  "design",
  // Off by default: many lists are short in practice, and a description doesn't say so. Ten large APIs have about 300 of these.
  "off",
  "An agent that looks for one thing in a list reads page after page if it can't filter, and all of them go into its context. That is expensive, and it gets more answers wrong.",
  "Add a parameter that fits the list, such as `status`, `from` and `to`, or a text to search for.",
  (api) => {
    const isPosition = positionAsker(api);
    const isDate = asker(api, ({ node }) => /^date/.test(text(get(node, "format")) ?? ""));
    const isFilter = remember((p) => {
      const name = simple(nameOf(p));
      const schema = api.family === "2.0" ? p : child(p, "schema");
      if (schema !== undefined && isDate(schema) !== false) return true;
      return !(isPosition(p) || LIMITS.has(name) || LOOKS.has(name) || saysWhatToShow(nameOf(p)));
    });
    // In OpenAPI 3.2, one parameter can be the whole query
    const find = parameterFinder(api, (p) => /^query(?:string)?$/.test(text(get(p, "in")) ?? ""));
    const isList = listAsker(api);
    const hasList = listFinder(api, (p) => isList(p) === true);
    const schemas = schemaFinder(api, "response");
    for (const o of api.uses) {
      if (o.method !== "GET") continue;
      const { places, unknown } = find(o);
      if (unknown || !places.some(isPosition) || places.some(isFilter)) continue;
      if (responses(api, o, /^2..$/).some((r) => hasList(o, schemas(o, r)))) report(api, o, "This list has pages, and no parameter to find something in it");
    }
  },
);
