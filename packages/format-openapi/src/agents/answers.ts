/** Rules about what an agent reads: errors, limits, work that goes on, and descriptions. */
import { get, isArray, isString, type Node } from "@apiward/engine";
import { child, entries, follow, text, type Place } from "../kong/api.ts";
import { perSecond } from "../retry.ts";
import { type Operation, type Answer, rule, unseen, report, remember, asker, list, schemaFinder, partsIn, perList, responses, simple, isTrue, isLost, fixed, perText } from "./api.ts";

const CODES = new Set(["code", "type", "errorcode", "errortype"]);
const ERRORS = new Set(["error", "errors"]);

export const errorHasCode = rule(
  "error-has-code",
  "design",
  "info",
  "An agent decides by the error what to do next: correct the request, wait, or ask. A text for people can change at any time, and a status such as 409 has several reasons.",
  "Describe a property `code` with a fixed value for each reason, or a `type` as in RFC 9457 that isn't always `about:blank`. A required property with another name counts too, if it lists its values with `enum` or `const`.",
  (api) => {
    const isFixed = asker(api, ({ node }) => fixed(node).some((node) => isString(node)));
    // A value that is the same for every error says nothing
    const says = asker(api, ({ node }) => fixed(node).some((v) => isString(v) && !/^(?:errors?|fail(?:ed|ure)?|success(?:ful)?|succeeded|ok|about:blank)$/i.test(v.value)));
    const isBlank = asker(api, ({ node }) => fixed(node).length === 1 && text(fixed(node)[0]) === "about:blank");
    const telling = remember((p) => entries(get(p.node, "properties")).flatMap((e): [string, Answer][] => {
      const answer = says({ doc: p.doc, pointer: [...p.pointer, "properties", e.key], node: e.value });
      return answer === false ? [] : [[e.key, answer]];
    }));
    const requiredIn = remember((p) => new Set([...list(p, "required")].map((r) => text(r.node))));
    /** A required property that lists its values: whatever its name is, an agent can decide by it. `required` can be in another part of `allOf`. */
    const hasNamed = remember((p): Answer => {
      const parts = partsIn(api, [p]);
      let left = 2000;
      let answer: Answer = false;
      for (const part of parts) for (const [name, says] of telling(part)) for (const other of parts) {
        if (--left < 0) return undefined;
        if (!requiredIn(other).has(name)) continue;
        if (says === true) return true;
        answer = undefined;
      }
      return answer;
    });
    // Inside `error` or `errors`, and in an `error` in there
    const levels: ((p: Place) => Answer)[] = [];
    for (const deep of [0, 1, 2]) {
      const inner = levels[deep - 1];
      const inItems = inner && asker(api, (p) => { const items = child(p, "items"); return items === undefined ? false : inner(items); });
      levels.push(asker(api, (p) => {
        let answer: Answer = false;
        for (const e of entries(get(p.node, "properties"))) {
          const name = simple(e.key);
          const at: Place = { doc: p.doc, pointer: [...p.pointer, "properties", e.key], node: e.value };
          if (CODES.has(name) && isBlank(at) !== true) return true;
          if (!ERRORS.has(name)) continue;
          // As in OAuth 2.0: `error` is the code, and the text for people is next to it
          const found = [isFixed(at) || (name === "error" && get(get(p.node, "properties"), "error_description") !== undefined), inner?.(at), inItems?.(at)];
          if (found.includes(true)) return true;
          if (inner !== undefined && found.includes(undefined)) answer = undefined;
        }
        const named = hasNamed(p);
        return named === false ? answer : named;
      }));
    }
    const inBody = levels[2] as (p: Place) => Answer;
    /** The body can also be a list of errors. */
    const hasCode = asker(api, (p) => { const items = child(p, "items"); return inBody(p) || (items === undefined ? inBody(p) : inBody(items)); });
    const schemas = schemaFinder(api, "response");
    const firstBad = perList((all) => all.find((s) => hasCode(s) === false));
    const isNew = unseen();
    for (const o of api.operations) for (const r of responses(api, o, /^(?:[45]..|default)$/i)) {
      const bad = firstBad(schemas(o, r));
      if (bad === undefined) continue;
      // As for request bodies, the schema itself is the place to change
      const end = follow(api.ctx, bad);
      const schema = isLost(end) ? bad : end;
      if (isNew(schema)) report(api, schema, "This error has no machine-readable `code` or `type` that says what went wrong");
    }
  },
);

/** Headers that lead to the result, or say when to ask again: `Location`, `Operation-Location`, `Retry-After`, `X-Job-Id`. */
const LEADS_ON = /location$|^link$|^retryafter$|asyncoperation$|(?:job|task|operation)(?:id|url|status)?$/;
/** Words with which a description says how to learn the result. */
const SAYS_NEXT = new RegExp(
  [
    /\bpoll(?:s|ed|ing)?\b/,
    // An operation that is about emails says nothing about its result with that word
    /\b(?:webhooks?|callbacks?|notif(?:y|ied|ies|ications?)|e-?mails?)\b[^.]{0,80}\b(?:results?|status|done|complet(?:e|es|ed|ion)|ready|finish(?:es|ed)|processed)\b/,
    /\byou(?:'ll| will)? (?:get|receive) (?:an?|the) (?:webhook|callback|notification|e-?mail|message)\b|\byou(?:'ll be| will be| are) notified\b/,
    /\b(?:get|check|see|query|fetch|retrieve|track|monitor)\b[^.]{0,80}\b(?:status|progress|result|state)\b/,
    /\b(?:when|once|after|until)\b[^.]{0,80}\b(?:ready|complet(?:e|es|ed)|finish(?:es|ed)|done|processed)\b/,
    /\b(?:try|call|request|ask|check)(?: \w+){0,3} (?:again|later)\b|\bsubsequent requests?\b|\b(?:GET|HEAD) `?\//,
  ].map((r) => r.source).join("|"),
  "i",
);

export const acceptedSaysNext = rule(
  "accepted-says-next",
  "design",
  "info",
  "An agent that gets `202 Accepted` and nothing else can't tell whether the work is done, still running or waiting for a person. Some then report it as done, and others send it again.",
  "Answer with an `id` or a `status`, or with a `Location` header that leads to the result. If that isn't possible, say in the description how to see that it is done.",
  (api) => {
    const schemas = schemaFinder(api, "response", () => true);
    const saysSomething = asker(api, ({ node }) => {
      const type = get(node, "type");
      const hasValue = (isArray(type) ? type.items : type === undefined ? [] : [type]).some((t) => !/^(?:object|null)$/.test(text(t) ?? ""));
      return hasValue || entries(get(node, "properties")).length > 0 || entries(get(node, "additionalProperties")).length > 0 || fixed(node).length > 0;
    });
    const hasBody = perList((all) => all.some((s) => saysSomething(s) !== false));
    const isExplained = perText((s) => SAYS_NEXT.test(s));
    const explains = (n: Node) => isExplained(text(get(n, "description")) ?? "");
    // In OpenAPI 3.2, a stream has a schema for each of its items
    const hasItems = (r: Place) => entries(get(r.node, "content")).some((e) => get(e.value, "itemSchema") !== undefined);
    const leadsOn = remember((r) => isLost(r) || entries(get(r.node, "links")).length > 0 || entries(get(r.node, "headers")).some((e) => LEADS_ON.test(simple(e.key))) || explains(r.node) || hasItems(r));
    for (const o of api.uses) {
      const node = get(get(o.node, "responses"), "202");
      const [r] = responses(api, o, /^202$/);
      if (node === undefined || r === undefined || leadsOn(r) || explains(o.node) || hasBody(schemas(o, r))) continue;
      // From OpenAPI 3.1 on, a description next to a `$ref` counts instead of the other. The result can also come as a callback
      if ((api.family !== "2.0" && api.family !== "3.0" && explains(node)) || entries(get(o.node, "callbacks")).length > 0) continue;
      report(api, { doc: o.doc, pointer: [...o.pointer, "responses", "202"], node }, "This says that the work is accepted, and nothing about how to learn that it is done");
    }
  },
);

/** When a limit is over: `reset_at` and `quotaReset`, and not `password_reset` or `offset`. */
const RESET = String.raw`(?:^|(?:limit|limiting|quota|throttle|throttling|window|usage|budget|credits?|tokens?|requests?))resets?`;
/** Headers that say when to try again: `Retry-After`, `X-RateLimit-Reset`, and `RateLimit`, which has the seconds in it. */
const RESETS = new RegExp(String.raw`retryafter|retryin(?!g)|ratelimit$|${RESET}`);
/** Properties that say it. `retry_attempts` and `retrying` don't. */
const WAITS = new RegExp(String.raw`retryafter|retry(?:at(?!t)|in(?!g)|delay|time(?!s)|when)|(?:next|earliest)(?:retry|try|attempt)|(?:available|allowed)(?:at|in|after)$|${RESET}(?:at|in|after|time|s|ms|seconds)?$|wait(?:for|time|seconds|ms|until)|cooldown|backoff`);
/** Not in "a second time", "an hour-long session" or "within a month of signup". */
const UNIT_OF_TIME = String.raw`(?:ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|h|hours?|days?|months?)\b(?!-| (?:of|time|attempt|try|retry|request|call)\b)`;
const COUNT = String.raw`\d{1,9}(?:\.\d{1,9})?|one|two|three|five|ten|fifteen|thirty|sixty`;
const TIME = String.raw`\b(?:${COUNT}|an?|(?:a )?few|(?:a )?couple of|several|next)[ -]?${UNIT_OF_TIME}`;
/** Within a sentence; the point in 1.5 doesn't end one. */
const NEAR = String.raw`(?:[^.]|\.\d){0,40}`;
const EACH = String.raw`(?:\bper|\ban?|\bevery|\beach|\/) ?${UNIT_OF_TIME}`;
const RETRY_WORDS = String.raw`\bretry[- _]?after\b|\bback(?:s|ed|ing)?[- ]?off\b|rate-?limit(?:-[a-z]{1,20}){0,3}-reset\b|\b(?:retry|try|wait|again)\b${NEAR}${TIME}`;
/** Words with which the description of a 429 says it. A limit such as "100 per minute" does, too. */
const SAYS_WHEN = new RegExp(String.raw`${RETRY_WORDS}|\b(?:resets?|available)\b${NEAR}(?:${TIME}|${EACH})|\b(?:after|within|every|per|each|for|in)(?: [a-z]{1,12}){0,3} ${TIME}|\b(?:\d[\d,]{0,15}|${COUNT})(?: [^.]{0,40})?${EACH}`, "i");
/** An operation can mention times for other reasons: "the weather of the next 5 days". */
const LIMITS_USE = new RegExp(String.raw`${RETRY_WORDS}|\brate[- ]?limit(?:s|ed)?\b${NEAR}${TIME}|\b(?:limit(?:s|ed)?|throttled|quota)\b${NEAR}${EACH}|\b(?:requests?|calls?|req)\b[^.]{0,20}${EACH}`, "i");

export const busySaysWhen = rule(
  "busy-says-when",
  "design",
  "info",
  "An agent that gets `429 Too Many Requests` or `503 Service Unavailable` has to decide when to try again. Without a hint it tries at once, which makes it worse, or gives up and says that it failed.",
  "Add a `Retry-After` header with the number of seconds. Or describe what the API has instead, such as `X-RateLimit-Reset` or a property `retry_after`. If there is nothing, say in the description how long to wait.",
  (api) => {
    const schemas = schemaFinder(api, "response");
    // In the error itself, or in an object or list in it: `{ error: { details: { retry_after: 5 } } }`
    let inBody: ((p: Place) => Answer) | undefined;
    for (let deep = 0; deep < 3; deep++) {
      const inner = inBody;
      inBody = asker(api, (p) => {
        const items = child(p, "items");
        const answers: Answer[] = [items === undefined || inner === undefined ? false : inner(items)];
        for (const e of entries(get(p.node, "properties"))) {
          if (perSecond(e.key) !== undefined || WAITS.test(simple(e.key))) return true;
          if (inner !== undefined) answers.push(inner({ doc: p.doc, pointer: [...p.pointer, "properties", e.key], node: e.value }));
        }
        return answers.includes(true) ? true : answers.includes(undefined) ? undefined : false;
      });
    }
    const hasWait = perList((all) => all.some((s) => inBody?.(s) !== false));
    const isExplained = perText((s) => SAYS_WHEN.test(s.replace(/\s+/g, " ")));
    const explains = (n: Node) => isExplained(text(get(n, "description")) ?? "");
    const isLimited = perText((s) => LIMITS_USE.test(s.replace(/\s+/g, " ")));
    const says = remember((r) => isLost(r) || entries(get(r.node, "headers")).some((e) => RESETS.test(simple(e.key))) || explains(r.node));
    const isNew = unseen();
    const plain = perText((s) => s.toLowerCase().replace(/\s+/g, " ").trim());
    const found = new Map<string, { readonly at: Place; readonly status: string; copies: number }>();
    for (const o of api.operations) {
      for (const status of ["429", "503"]) {
        const node = get(get(o.node, "responses"), status);
        const [r] = responses(api, o, new RegExp(`^${status}$`));
        if (node === undefined || r === undefined || says(r) || isLimited(text(get(o.node, "description")) ?? "") || hasWait(schemas(o, r))) continue;
        // From OpenAPI 3.1 on, a description next to a `$ref` counts instead of the other
        if (api.family !== "2.0" && api.family !== "3.0" && explains(node)) continue;
        if (!isNew(r)) continue; // most operations share one, and that is the place to change
        // Others have a copy of it
        const key = r.node === node ? `${status} ${plain(text(get(node, "description")) ?? "")}` : `$ref ${found.size}`;
        const known = found.get(key);
        if (known === undefined) found.set(key, { at: r, status, copies: 0 });
        else known.copies++;
      }
    }
    for (const { at, status, copies } of found.values()) {
      report(api, at, `This ${status} doesn't say how long to wait before trying again`, copies === 0 ? undefined : `, and ${copies === 1 ? "one other operation has the same" : `${copies} other operations have the same`}`);
    }
  },
);

export const descriptionTellsApart = rule(
  "description-tells-apart",
  "docs",
  "info",
  "An agent chooses between tools by their names and descriptions. With the same description, only the names are left, and it takes the wrong one more often. Often such a text was copied, and is wrong in one place.",
  "Say in each description what this operation does that the others don't.",
  (api) => {
    const groups = new Map<string, Operation[]>();
    const plain = perText((s) => s.toLowerCase().replace(/\s+/g, " ").trim());
    for (const o of api.operations) {
      // The old and the new one of a pair can say the same, and nothing makes a tool of the others
      if (isTrue(get(o.node, "deprecated")) || o.method === "HEAD" || o.method === "OPTIONS") continue;
      const said = [text(get(o.node, "description")), text(get(o.node, "summary"))].find((s) => s !== undefined && plain(s) !== "");
      if (said === undefined) continue;
      const key = plain(said);
      const known = groups.get(key);
      if (known === undefined) groups.set(key, [o]);
      else known.push(o);
    }
    const named = (o: Operation) => (text(get(o.node, "operationId")) || `${o.method} ${o.pointer.at(-2) ?? ""}`).slice(0, 100);
    for (const [first, ...others] of groups.values()) {
      if (first === undefined || others.length === 0) continue;
      const what = plain(text(get(first.node, "description")) ?? "") === "" ? "summary" : "description";
      const summaries = new Set([first, ...others].map((o) => plain(text(get(o.node, "summary")) ?? "")));
      const rest = others.length > 3 ? `${others.slice(0, 3).map((o) => `"${named(o)}"`).join(", ")} and ${others.length - 3} more` : others.map((o) => `"${named(o)}"`).join(", ").replace(/, (?="[^"]*"$)/, " and ");
      const hint = what === "description" && summaries.size > others.length ? ". Their summaries differ, but not every tool has them" : "";
      report(api, first, `"${named(first)}" has the same ${what} as ${rest}${hint}`);
    }
  },
);
