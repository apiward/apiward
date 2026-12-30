/** Rules about the tools themselves and what an agent sends. */
import { get, isArray, isObject, isString } from "@apiward/engine";
import { child, entries, follow, text, type Place } from "../kong/api.ts";
import { isRepeatKey } from "../repeat-key.ts";
import { LONGEST, rule, targetOf, unseen, report, asker, list, isJsonOrForm, type Schemas, NONE, perList, isTrue, isFalse, parameterFinder, isLost, bodyFinder } from "./api.ts";

export const operationIdIsToolName = rule(
  "operation-id-is-tool-name",
  "naming",
  "error",
  "Tools for AI agents take the operationId as the name of the tool. Most allow 1 to 64 letters, digits, '_' and '-', and refuse a tool with another name, or all tools of the API.",
  "Use only letters, digits, '_' and '-', at most 64 of them, such as `addThing`. If generated clients already use the old name, their method is renamed too.",
  ({ ctx, operations }) => {
    for (const { doc, pointer, node } of operations) {
      const id = get(node, "operationId");
      if (!isString(id) || id.value === "") continue; // there is another rule for that
      const problem = id.value.length > LONGEST ? `it has ${id.value.length} characters, and ${LONGEST} is a common limit` : /^[A-Za-z0-9_-]+$/.test(id.value) ? undefined : "it has other characters than letters, digits, '_' and '-'";
      if (problem !== undefined) ctx.reportAt(doc, [...pointer, "operationId"], id, `operationId "${id.value}" can't be the name of a tool: ${problem}`);
    }
  },
);

export const createIsRepeatable = rule(
  "create-is-repeatable",
  "design",
  "warn",
  "When an answer gets lost, an agent sends the request again. Without a key by which the API recognizes the second one, that makes two orders, or two payments.",
  "Add a required header parameter `Idempotency-Key`, and answer a second request with the same key like the first one. Waive this where a second request does no harm.",
  (api) => {
    const find = parameterFinder(api, (p) => /^(?:header|query|formData)$/.test(text(get(p, "in")) ?? "") && isRepeatKey(text(get(p, "name")) ?? ""));
    const bodiesOf = bodyFinder(api, () => true);
    const has = asker(api, ({ node }) => entries(get(node, "properties")).some((e) => isRepeatKey(e.key)));
    const needs = asker(api, ({ node }) => {
      const required = get(node, "required");
      return isArray(required) && required.items.some((k) => isRepeatKey(text(k) ?? ""));
    });
    const allNeed = perList((all) => all.length > 0 && all.every((b) => needs(b) !== false));
    const someHave = perList((all) => all.some((b) => has(b) !== false));
    for (const o of api.uses) {
      // One that only searches or calculates answers with 200
      if (o.method !== "POST" || get(get(o.node, "responses"), "201") === undefined) continue;
      const { places, unknown } = find(o);
      const bodies = bodiesOf(o);
      if (unknown || bodies === undefined || places.some((p) => isTrue(get(p.node, "required")))) continue;
      if (allNeed(bodies)) continue;
      const [key] = places;
      if (key !== undefined) report(api, o, `"${text(get(key.node, "name"))}" makes this request safe to repeat, but it isn't required, so an agent can leave it out`);
      else if (someHave(bodies)) report(api, o, "The key in the body that makes this request safe to repeat isn't required, so an agent can leave it out");
      else report(api, o, "This creates something, and has no key such as a required `Idempotency-Key` header that makes it safe to repeat");
    }
  },
);

export const bodyRefusesUnknown = rule(
  "body-refuses-unknown",
  "design",
  "info",
  "Agents sometimes make up a field, or misspell one. An API that ignores it answers as if all went well, and the agent never learns that a part of its request was lost.",
  "Write `additionalProperties: false`, or `unevaluatedProperties: false` next to `allOf` from OpenAPI 3.1 on, and answer unknown fields with an error.",
  (api) => {
    const keys = api.family === "2.0" || api.family === "3.0" ? ["additionalProperties"] : ["additionalProperties", "unevaluatedProperties"];
    // With a schema, other fields are what the body is for
    // `additionalProperties: false` would refuse the fields in `allOf`, and there is nothing else before OpenAPI 3.1
    const isClosed = asker(api, ({ node }) => (keys.length === 1 && get(node, "allOf") !== undefined) || keys.some((k) => isFalse(get(node, k)) || entries(get(node, k)).length > 0));
    const hasFields = asker(api, ({ node }) => entries(get(node, "properties")).length > 0);
    const bodiesOf = bodyFinder(api, isJsonOrForm);
    const isNew = unseen();
    const lists = new Set(api.uses.map((o) => bodiesOf(o) ?? NONE));
    for (const list of lists) for (const body of list) {
      // The schema itself is the place to change, and several operations can use it
      if (hasFields(body) !== true || isClosed(body) !== false) continue;
      const end = follow(api.ctx, body);
      const schema = isLost(end) ? body : end;
      if (isNew(schema)) report(api, schema, "This request body doesn't refuse unknown fields");
    }
  },
);

export const argumentHasSimpleName = rule(
  "argument-has-simple-name",
  "naming",
  "info",
  "The names of parameters and body fields become the names of a tool's arguments. Some models can't write one such as `filter[name]` or `order.key`, and then every call of the tool fails.",
  "In a new API, use only letters, digits and '_', such as `filter_name`. A new name for an existing query parameter or field breaks clients, so turn this rule off there.",
  (api) => {
    const tell = (p: Place, name: string) => {
      if (name !== "" && !/^[A-Za-z0-9_]+$/.test(name)) report(api, p, `"${name}" has other characters than letters, digits and '_', and not every model can write such a name for an argument`);
    };
    const isNew = unseen();
    const isAnswer = asker(api, ({ node }) => isTrue(get(node, "readOnly")));
    const isRef = (p: Place) => isString(get(p.node, "$ref"));
    const bodiesOf = bodyFinder(api, () => true);
    const inContent = (p: Place) => entries(get(p.node, "content")).flatMap((e) => child(follow(api.ctx, { doc: p.doc, pointer: [...p.pointer, "content", e.key], node: e.value }), "schema") ?? []);
    const lists = new Set<Schemas>();
    for (const o of api.uses) {
      // Not headers: `Idempotency-Key` is right for one
      for (const owner of [o, ...o.items].filter(isNew)) for (const p of list(owner, "parameters")) {
        const at = follow(api.ctx, p);
        const where = text(get(at.node, "in")) ?? "";
        if (!/^(?:query|querystring|path|formData)$/.test(where) || !isNew(at)) continue;
        if (where !== "querystring") tell(at, text(get(at.node, "name")) ?? ""); // its fields are the parameters
        // An object has fields too
        const own = child(at, "schema");
        lists.add(own !== undefined ? [own] : inContent(at));
      }
      lists.add(bodiesOf(o) ?? NONE);
    }
    for (const schemas of lists) {
      const open = [...schemas];
      for (let p = open.pop(); p !== undefined; p = open.pop()) {
        if (!isNew(p)) continue;
        if (isRef(p)) {
          const target = targetOf(api, p); // one step: what is next to each reference counts
          if (target !== undefined) open.push(target);
          if (api.family === "2.0" || api.family === "3.0") continue; // nothing next to it counts
        }
        for (const e of entries(get(p.node, "properties"))) {
          const field: Place = { doc: p.doc, pointer: [...p.pointer, "properties", e.key], node: e.value };
          if (isAnswer(field) === true) continue; // only in answers
          tell(field, e.key);
          open.push(field);
        }
        for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) for (const part of list(p, key)) open.push(part);
        if (api.family !== "2.0" && api.family !== "3.0") {
          for (const key of ["dependentSchemas", "patternProperties"]) for (const e of entries(get(p.node, key))) open.push({ doc: p.doc, pointer: [...p.pointer, key, e.key], node: e.value });
          for (const key of ["then", "else"]) open.push(child(p, key) ?? p);
        }
        for (const key of ["items", "additionalProperties"]) {
          const inner = child(p, key);
          if (inner !== undefined && isObject(inner.node)) open.push(inner);
        }
      }
    }
  },
);
