/** Rules about money and other quantities. */
import { FACTOR, FACTORS, get, isArray, isCurrencyName, isMoneyName, isObject, isString, isUnitName, MEASURES, namesCurrency, namesUnit, saysCurrency, saysNotMoney, saysUnit, SIZES, words, type Node } from "@apiward/engine";
import { child, entries, follow, text, type Place } from "../kong/api.ts";
import { type Api, rule, targetOf, unseen, report, remember, asker, list, type Schemas, NONE, schemaFinder, responses, isLost, bodyFinder, fixed, nameOf } from "./api.ts";

const descriptionOf = (node: Node) => (text(get(node, "description")) ?? "").slice(0, 2000);
/** Something says that a text named `price` is an amount: it is often the ID of a price, and then nothing else is said about it. */
function saysAmount(node: Node): boolean {
  const examples = get(node, "examples"); // those of a parameter have names
  const all = [get(node, "example"), get(node, "default"), ...(isArray(examples) ? examples.items : entries(examples).map((e) => get(e.value, "value")))];
  return ["description", "pattern", "format"].some((k) => get(node, k) !== undefined) || all.some((n) => /^\W*\d/.test(text(n) ?? ""));
}

/** Whether a schema with such a name holds an amount of money. A parameter can say more about it. */
function moneyAsker(api: Api): (name: string, p: Place, parameter?: Node) => boolean {
  const typesOf = (node: Node) => {
    const type = get(node, "type");
    return (isArray(type) ? type.items : type === undefined ? [] : [type]).map((t) => text(t) ?? "").filter((t) => t !== "null");
  };
  const isValue = asker(api, ({ node }) => typesOf(node).some((t) => /^(?:number|integer|string)$/.test(t)));
  const isText = asker(api, ({ node }) => { const types = typesOf(node); return types.length > 0 && types.every((t) => t === "string"); });
  // `cost: { enum: [low, high] }`
  const isWord = (n: Node) => isString(n) && n.value !== "" && !/\d/.test(n.value);
  const isOther = asker(api, ({ node }) => saysNotMoney(descriptionOf(node)) || text(get(node, "format")) === "uuid" || fixed(node).some(isWord));
  const isAmount = asker(api, ({ node }) => saysAmount(node));
  return (name, p, parameter) => isMoneyName(name) && isValue(p) === true && isOther(p) === false
    && (words(name).at(-1) !== "price" || isText(p) !== true || isAmount(p) !== false || (parameter !== undefined && saysAmount(parameter)));
}

interface Field extends Place {
  readonly name: string;
  /** The object that has it. */
  readonly owner: Place;
  /** That object, or one around it, has what was looked for, or can have it: a part of it isn't known. */
  readonly explained: boolean;
}

/** The schemas of all requests and answers. */
function bodies(api: Api): Set<Schemas> {
  const bodiesOf = bodyFinder(api, () => true);
  const answers = schemaFinder(api, "response", () => true);
  const lists = new Set<Schemas>();
  for (const o of api.uses) {
    lists.add(bodiesOf(o) ?? NONE);
    for (const r of responses(api, o, /./)) lists.add(answers(o, r));
  }
  return lists;
}

/** All properties in these schemas. One that is in several objects can come twice: with and without a property next to it that `explains`. */
function* fieldsIn(api: Api, lists: Iterable<Schemas>, explains?: (name: string) => boolean): Generator<Field> {
  const own = asker(api, ({ node }) => explains !== undefined && entries(get(node, "properties")).some((e) => explains(e.key)));
  const seen = { with: unseen(), without: unseen() };
  type Item = { readonly at: Place; readonly explained: boolean };
  for (const schemas of lists) {
    const open: Item[] = schemas.map((at) => ({ at, explained: false }));
    for (let item = open.pop(); item !== undefined; item = open.pop()) {
      const { at: p } = item;
      const explained = item.explained || (explains !== undefined && own(p) !== false);
      if (!(explained ? seen.with : seen.without)(p)) continue;
      const add = (at: Place | undefined) => {
        if (at !== undefined && isObject(at.node)) open.push({ at, explained });
      };
      if (isString(get(p.node, "$ref"))) {
        const target = targetOf(api, p);
        if (target !== undefined) add(target);
        if (api.family === "2.0" || api.family === "3.0") continue; // nothing next to it counts
      }
      for (const e of entries(get(p.node, "properties"))) {
        const at: Place = { doc: p.doc, pointer: [...p.pointer, "properties", e.key], node: e.value };
        yield { ...at, name: e.key, owner: p, explained };
        add(at);
      }
      for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) for (const part of list(p, key)) add(part);
      for (const key of ["items", "additionalProperties"]) add(child(p, key));
    }
  }
}

/** The schemas of a parameter: in Swagger 2.0 it is one itself, and it can have `content`. */
function parameterSchemas(api: Api, p: Place): Schemas {
  if (api.family === "2.0") return [p];
  const schema = child(p, "schema");
  if (schema !== undefined) return [schema];
  return entries(get(p.node, "content")).flatMap((e) => child(follow(api.ctx, { doc: p.doc, pointer: [...p.pointer, "content", e.key], node: e.value }), "schema") ?? []);
}

/**
 * The parameters in these places that at least one operation has without another one next to it that `explains`. Each comes
 * once: thousands of operations can share thousands with their path. With one that isn't known, nothing is said about the others.
 */
function* unexplainedParameters(api: Api, isIn: RegExp, explains: (name: string) => boolean): Generator<Place> {
  const keyOf = (p: Place) => `${text(get(p.node, "in"))} ${nameOf(p)}`;
  const inList = remember((owner) => {
    const all = [...list(owner, "parameters")].map((p) => follow(api.ctx, p));
    return { explained: all.some((p) => isLost(p) || explains(nameOf(p))), keys: new Set(all.map(keyOf)), found: all.filter((p) => isIn.test(text(get(p.node, "in")) ?? "")) };
  });
  const isNew = unseen();
  const left = new Map<Node, readonly Place[]>();
  for (const o of api.uses) {
    const own = inList(o);
    if (own.explained || o.isIncomplete || o.items.some((item) => inList(item).explained)) continue;
    for (const p of own.found) if (isNew(p)) yield p;
    const nearer = [own.keys];
    for (const item of o.items) {
      const { found, keys } = inList(item);
      const later: Place[] = [];
      for (const p of left.get(item.node) ?? found) {
        if (nearer.some((list) => list.has(keyOf(p)))) later.push(p); // the operation has its own instead
        else if (isNew(p)) yield p;
      }
      left.set(item.node, later);
      nearer.push(keys);
    }
  }
}

export const moneyHasCurrency = rule(
  "money-has-currency",
  "design",
  "info",
  "Without a currency, an agent has to guess whether 1000 means dollars, cents or yen, and it guesses about somebody's money.",
  "Add a property `currency` next to the amount, with a code of ISO 4217 such as `EUR`. If it is always the same one, name it in the description, such as \"In euro cents\".",
  (api) => {
    const says = asker(api, ({ node }) => saysCurrency(descriptionOf(node)));
    const isMoney = moneyAsker(api);
    const isNew = unseen();
    const tell = (p: Place, name: string) => {
      if (!namesCurrency(name) && isNew(p)) report(api, p, `Nothing says which currency "${name}" is in`);
    };
    const look = (lists: Iterable<Schemas>) => {
      for (const f of fieldsIn(api, lists, isCurrencyName)) if (!f.explained && isMoney(f.name, f) && says(f) === false) tell(f, f.name);
    };
    look(bodies(api));
    // An agent that looks for orders above 50 dollars sends 50 or 5000, and a wrong guess only gives a wrong list
    const inside: Schemas[] = [];
    for (const p of unexplainedParameters(api, /^query(?:string)?$/, isCurrencyName)) {
      const description = descriptionOf(p.node);
      if (saysCurrency(description)) continue;
      const schemas = parameterSchemas(api, p);
      if (!saysNotMoney(description) && schemas.some((s) => isMoney(nameOf(p), s, p.node) && says(s) === false)) tell(p, nameOf(p));
      inside.push(schemas);
    }
    look(inside);
  },
);

export const moneyIsExact = rule(
  "money-is-exact",
  "design",
  "info",
  "Most clients read `type: number` as a binary floating point number, which can't hold 0.1 exactly, so sums are off by a cent sooner or later.",
  "In a new API, use an integer in the smallest unit, such as cents, or a string such as \"12.50\". Another type breaks the clients of an existing one, so turn this rule off there.",
  (api) => {
    const isFloat = asker(api, ({ node }) => {
      const type = get(node, "type");
      return text(type) === "number" || (isArray(type) && type.items.some((t) => text(t) === "number"));
    });
    const isNew = unseen();
    const isMoney = moneyAsker(api);
    for (const f of fieldsIn(api, bodies(api))) if (isMoney(f.name, f) && isFloat(f) === true && isNew(f)) report(api, f, `"${f.name}" is money as a floating point number, which can't hold every amount exactly`);
  },
);

export const quantityHasUnit = rule(
  "quantity-has-unit",
  "design",
  "info",
  "An agent that reads `duration: 30` can't tell seconds from milliseconds, and one that sends `timeout: 30` guesses.",
  "Name the unit in the description, such as \"In seconds\". In a new API, put it in the name too: `timeout_ms`.",
  (api) => {
    const lastOf = (name: string) => words(name).at(-1) ?? "";
    const isNumeric = asker(api, ({ node }) => {
      const type = get(node, "type");
      return (isArray(type) ? type.items : [type]).some((t) => /^(?:number|integer)$/.test((t && text(t)) ?? ""));
    });
    // Also titles, such as `ONE_MINUTE` for 60
    const says = asker(api, ({ node }) => saysUnit(descriptionOf(node)) || namesUnit(text(get(node, "title")) ?? ""));
    // `weight: { maximum: 1 }`, and the volume of a sound
    const isFactor = asker(api, ({ node }) => {
      const most = get(node, "maximum");
      const number = most?.kind === "scalar" && most.value !== null ? Number(most.value) : Number.NaN;
      return number <= 1 || number === 100 || FACTOR.test(descriptionOf(node));
    });
    const needs = (name: string, p: Place) => {
      if (namesUnit(name) || isNumeric(p) !== true || says(p) !== false) return false;
      return !FACTORS.has(lastOf(name)) || isFactor(p) === false;
    };
    const isNew = unseen();
    const tell = (p: Place, name: string) => {
      if (isNew(p)) report(api, p, `Nothing says which unit "${name}" has`);
    };
    /** `screen_width` isn't next to `color_depth`, but to `screen_depth`. */
    const lasts = remember((p) => {
      const found = new Map<string, Set<string>>();
      for (const e of entries(get(p.node, "properties"))) {
        const all = words(e.key), last = all.pop() ?? "", before = all.join(" ");
        const known = found.get(before);
        if (known === undefined) found.set(before, new Set([last]));
        else known.add(last);
      }
      return found;
    });
    const isMeasure = (f: Field) => {
      const last = lastOf(f.name);
      const beside = () => lasts(f.owner).get(words(f.name).slice(0, -1).join(" "));
      if (SIZES.has(last)) return beside()?.has("weight") === true || beside()?.has("depth") === true;
      // An event that repeats: `frequency: weekly, interval: 2`
      return MEASURES.has(last) && !(last === "interval" && (beside()?.has("frequency") === true || beside()?.has("freq") === true));
    };
    const look = (lists: Iterable<Schemas>) => {
      for (const f of fieldsIn(api, lists, isUnitName)) {
        if (!f.explained && isMeasure(f) && needs(f.name, f)) tell(f, f.name);
      }
    };
    look(bodies(api));
    const inside: Schemas[] = [];
    for (const p of unexplainedParameters(api, /^(?:query|querystring|header|path|formData)$/, isUnitName)) {
      const description = descriptionOf(p.node);
      if (saysUnit(description)) continue;
      const schemas = parameterSchemas(api, p);
      const last = lastOf(nameOf(p));
      if (MEASURES.has(last) && !(FACTORS.has(last) && FACTOR.test(description)) && schemas.some((s) => needs(nameOf(p), s))) tell(p, nameOf(p));
      inside.push(schemas);
    }
    look(inside);
  },
);
