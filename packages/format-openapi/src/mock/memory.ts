/** Answers one request with what its session remembers, and remembers what the request changes. */
import { fingerprint, type Like, type MockAnswer, type MockRequest, type MockSession, type PointerSegment } from "@apiward/engine";
import { isEqual, jsonPatch } from "./json-patch.ts";
import { at, isDeep, leaveOut, mend, mergePatch, nameIn, pathOf, withAt } from "./json.ts";
import { flag, isObj, text, type Obj, type Place, type Places } from "./place.ts";
import { pairsOf } from "./read.ts";
import { isKeyItself } from "../repeat-key.ts";
import { headerOf, mediaType, WITH_SESSION, type RequestCheck } from "./request.ts";
import { about, problem, type Responses } from "./response.ts";
import { decoded } from "./route.ts";
import { idAmong, keyOf, meansId, namesIn, parsed, slotsOf, valuesFor, type Creation, type Made, type Role, type Slot } from "./state.ts";
import { descriptionsOf } from "./unknown.ts";

export interface Situation {
  readonly places: Places;
  readonly check: RequestCheck;
  readonly responses: Responses;
  readonly role: Role;
  readonly session: MockSession;
  readonly wanted: { readonly dynamic: boolean; readonly seed: number };
  readonly method: string;
  readonly path: string;
  readonly label: string;
}

/** The resource itself, and what is around it, such as `meta` next to `data`. */
interface Parts {
  readonly core: Obj;
  readonly around: Obj;
}

/** An answer that is given again. */
interface Answered extends Pick<MockAnswer, "status" | "headers" | "body"> {
  /** Of the request. */
  readonly print: string;
}

/** An answer to a POST, before it is sent. */
interface Draft {
  readonly value: unknown;
  readonly headers: MockAnswer["headers"];
}

/** Other data for a resource whose place is taken, before the mock counts: a schema can have only a few words or numbers. */
const MOST_TRIES = 3;
/** As many as a session can have. */
const MOST_TAKEN = 10_000;
/** Places where `null` was sent, each a question to the schema. */
const MOST_NULLS = 30;

export const isGood = (a: MockAnswer) => a.status >= 200 && a.status < 300 && a.reason === undefined;
export const warned = (a: MockAnswer, message: string, where?: string): MockAnswer => ({ ...a, warnings: [...(a.warnings ?? []), about(message, where)] });
const UNREAD = "The mock doesn't read this body, as it is too large or of another type, so it doesn't remember what was sent";
const full = () => problem(507, "The mock can't remember more", "the session has as many resources as the mock remembers; DELETE /__sessions/<name> makes it forget them");

export class Memory {
  private readonly s: Situation;

  constructor(situation: Situation) {
    this.s = situation;
  }

  answer(request: MockRequest, sent: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { role, method } = this.s;
    const path = this.valuesOf(sent);
    if (method === "POST") return this.once(request, () => this.made(request, path, like));
    return role.at === undefined ? this.usual(request, like) : this.use(role.at, request, path, like);
  }

  /** The first answer again, if the request has the same key as one before. Only for a key that the contract has. */
  private once(request: MockRequest, make: () => MockAnswer): MockAnswer {
    const { session, responses, places, label } = this.s;
    const query = pairsOf(request.query);
    const found = this.repeatKey(request, query);
    if (found === undefined) return make();
    const key = JSON.stringify([label, found.key]);
    // What it asks of the mock itself can be different, such as no answer. Clients make up a new boundary for each form
    const boundary = /^multipart\/.*?;\s*boundary="?([^";]+)/is.exec(request.headers["content-type"] ?? "")?.[1];
    const print = fingerprint([request.path, JSON.stringify(query.filter(([name]) => !WITH_SESSION.includes(name))), boundary === undefined ? request.body : request.body.replaceAll(boundary, "")]);
    const before = parsed(session.answered(key) ?? "") as Answered | undefined;
    if (before !== undefined && before.print !== print) return responses.error(request, 422, "The key was used before", `another request had the same "${found.name}", and only the same request can have it again`);
    // The contract can have changed since
    const schema = before === undefined ? undefined : responses.schemaOf(before.status, before.headers["content-type"] ?? "");
    const value = before === undefined ? undefined : parsed(before.body);
    if (before !== undefined && (schema === undefined || value === undefined || places.schemas.validateExample(schema, value, "output").every((e) => e.unchecked === true))) {
      return { status: before.status, headers: { ...before.headers, "idempotent-replayed": "true" }, body: before.body };
    }
    const answer = make();
    if (isGood(answer)) session.remember(key, JSON.stringify({ print, status: answer.status, headers: answer.headers, body: answer.body } satisfies Answered));
    return answer;
  }

  /** Such as `Idempotency-Key`, or `clientToken` in the body. */
  private repeatKey(request: MockRequest, query: ReturnType<typeof pairsOf>): { readonly name: string; readonly key: string } | undefined {
    const { check, places } = this.s;
    const keys = check.parameters.filter((p) => isKeyItself(p.name));
    const inQuery = new Map(keys.some((p) => p.in === "query") ? query : []);
    for (const { in: where, name } of keys) {
      const key = where === "header" ? headerOf(request.headers, name) : where === "query" ? inQuery.get(name) : undefined;
      if (key !== undefined && key !== "") return { name, key };
    }
    const media = check.mediaFor(mediaType(request.headers["content-type"]));
    const schema = media && places.at(media.place, "schema");
    const names = [...keys.filter((p) => p.in === "formData").map((p) => p.name), ...(schema === undefined ? [] : [...this.described([schema]).names.keys()].filter(isKeyItself))];
    // Large bodies are only read again if there can be a key
    const sent = names.length === 0 ? undefined : check.bodyOf(request);
    for (const name of names) {
      const key = isObj(sent) && Object.hasOwn(sent, name) ? sent[name] : undefined;
      if (typeof key === "string" && key !== "") return { name, key };
    }
    return undefined;
  }

  private made(request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { creates, makesUnknown } = this.s.role;
    if (creates?.inLocation !== undefined) return this.createAt(creates, creates.inLocation(), request, path, like);
    if (creates !== undefined) return this.create(creates, request, path, like);
    if (makesUnknown !== true) return this.usual(request, like);
    return warned(this.usual(request, like), `Nothing in the answer of ${this.s.label} says where the new resource is, so the mock doesn't remember it. A link in the contract can say it`);
  }

  /** The values of the path, as plain text. */
  valuesOf(sent: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
    return new Map([...sent].map(([name, text]) => [name, this.plain(name, text)]));
  }

  /** A value of the path: "5" for ";id=5", if that is how the contract writes it. */
  private plain(name: string, sent: string): string {
    const parameter = this.s.check.parameters.find((p) => p.in === "path" && p.name === name);
    const value = parameter !== undefined && /^(?:matrix|label)$/.test(text(parameter.place, "style") ?? "") ? this.s.check.valueOf(parameter, sent) : undefined;
    return typeof value === "string" || typeof value === "number" ? String(value) : decoded(sent);
  }

  /** As without a session. */
  private usual(request: MockRequest, like: Like | undefined, more: { readonly dynamic?: boolean; readonly code?: number; readonly seed?: number } = {}): MockAnswer {
    return this.s.responses.answer(request, { ...this.s.wanted, ...more }, like === undefined ? {} : { like });
  }

  private create(creation: Creation, request: MockRequest, path: ReadonlyMap<string, string>, given: Like | undefined): MockAnswer {
    const { session, responses, label, method, wanted } = this.s;
    const number = session.next(label);
    const seed = (n: number) => (wanted.seed + number + n * 1_000_003) % 4294967296;
    const sent = given?.value;
    let like = given;
    let answer = this.usual(request, like, { seed: seed(0) });
    if (!isGood(answer)) return answer;
    // The `id` of "/orders/{id}/items" is that of the order, and not of the new item
    const ids = new Set(slotsOf(creation, parsed(answer.body)).flatMap((s) => ("path" in s ? [s.path.at(-1) as string] : [])));
    if (like?.members !== undefined && [...like.members.keys()].some((name) => ids.has(name))) {
      like = { ...like, members: new Map([...like.members].filter(([name]) => !ids.has(name))) };
      answer = this.usual(request, like, { seed: seed(0) });
    }
    const query = pairsOf(request.query);
    const valuesOf = ({ value, headers }: Draft) => valuesFor(creation, { request, method, path, answer: { status: answer.status, headers }, value, sent, query } satisfies Made);
    const isFree = (values: readonly string[]) => session.get(keyOf(creation.at, values)) === undefined;

    let draft: Draft = { value: parsed(answer.body), headers: answer.headers };
    let values = valuesOf(draft);
    if ("lost" in values) return warned(answer, creation.link !== undefined ? `Link "${creation.link.name}" has no value for "${values.lost}", so the mock doesn't remember what ${label} made` : `The answer has no property for "${values.lost}", so the mock doesn't remember what ${label} made. A link in the contract can say where it is`);
    const slots = slotsOf(creation, draft.value);
    const overlaid = this.overlaid(draft, slots, answer.status, sent);
    const chosen = valuesOf(overlaid.draft);
    if (!("lost" in chosen)) [draft, values] = [overlaid.draft, chosen];
    // An example is the same each time, but the second order is another one. Unless the client chose the id itself
    const isChosen = slots.some((s) => "path" in s && this.sentAt(sent, s.path) !== undefined && this.sentAt(sent, s.path) === at(draft.value, s.path));
    if (!isFree(values) && !isChosen) {
      const [next] = this.others(draft, slots, answer.status, number, (n) => this.usual(request, like, { seed: seed(n), dynamic: true, code: answer.status }), (d) => {
        const v = valuesOf(d);
        return !("lost" in v) && isFree(v);
      });
      if (next !== undefined) [draft, values] = [next, valuesOf(next) as readonly string[]];
    }
    if (!isFree(values)) {
      if (responses.has(409)) return responses.error(request, 409, "There is one already", "the session has this resource already");
      answer = warned(answer, "The session had this resource already, and now has the new one");
    }
    if (request.body !== "" && sent === undefined) answer = warned(answer, UNREAD, "body");
    const { value, lost } = this.completed(creation.at, values, this.resourceOf(answer.status, sent, draft.value));
    if (!session.set(keyOf(creation.at, values), JSON.stringify(value))) return full();
    answer = this.told(answer, [...overlaid.lost, ...lost], sent);
    answer = { ...answer, headers: draft.headers, ...(draft.value !== undefined ? { body: `${JSON.stringify(draft.value, null, 2)}\n` } : {}) };
    const isSaid = headerOf(answer.headers, "location") !== undefined && !slots.some((s) => "header" in s && s.header === "location");
    return isSaid ? this.located(answer, request, `${this.base(request)}${creation.address(values)}`) : answer;
  }

  /** What was sent for a part of the answer, where one of the two can be wrapped. */
  private sentAt(sent: unknown, path: readonly string[]): unknown {
    return at(sent, path) ?? (isObj(sent) ? at(this.partsOf(sent)?.core, path.slice(-1)) : undefined);
  }

  /** An answer with what was sent, also if the contract has an example: the generator takes over only what is small and has a name. */
  private overlaid(draft: Draft, slots: readonly Slot[], status: number, sent: unknown): { readonly draft: Draft; readonly lost: readonly string[] } {
    const { places, responses } = this.s;
    const schema = responses.schemaOf(status);
    const parts = isObj(sent) ? this.partsOf(sent) : undefined;
    if (parts !== undefined && schema !== undefined && isObj(draft.value) && this.isPart(schema)) {
      const { names, open } = this.described(this.coresOf(schema));
      const sentCore = open ? parts.core : Object.fromEntries(Object.entries(parts.core).filter(([name]) => names.has(name)));
      const said = this.partsOf(draft.value) ?? { core: {}, around: {} };
      const value = this.wrapped({ ...said.around, ...parts.around }, { ...said.core, ...sentCore });
      const mended = mend(value, (v) => places.schemas.validate(schema, v, "output"), () => draft.value);
      const core = mended && this.core(mended.value);
      if (mended !== undefined && isObj(core)) return { draft: { ...draft, value: mended.value }, lost: Object.keys(sentCore).filter((key) => Object.hasOwn(core, key) && !isWithin(sentCore[key], core[key])) };
    }
    const slot = slots.at(-1);
    const id = slot !== undefined && "path" in slot ? this.sentAt(sent, slot.path) : undefined;
    if (slot === undefined || !("path" in slot) || (typeof id !== "string" && typeof id !== "number")) return { draft, lost: [] };
    const other = { ...draft, value: withAt(draft.value, slot.path, id) };
    return { draft: this.validFor(status)(other) ? other : draft, lost: [] };
  }

  /** The same with other ids that are right for the contract and still free: first those of other data, and then counted ones. */
  private *others(draft: Draft, slots: readonly Slot[], status: number, number: number, make: (n: number) => MockAnswer, isFree: (draft: Draft) => boolean): Generator<Draft> {
    const isValid = this.validFor(status);
    const put = (d: Draft, slot: Slot, value: unknown): Draft => ("path" in slot ? { ...d, value: withAt(d.value, slot.path, value) } : { ...d, headers: { ...d.headers, [slot.header]: String(value) } });
    const get = (d: Draft, slot: Slot) => ("path" in slot ? at(d.value, slot.path) : headerOf(d.headers, slot.header));
    let last = draft;
    for (let n = 1; n <= MOST_TRIES; n++) {
      const other = make(n);
      const from: Draft = { value: parsed(other.body), headers: other.headers };
      const next = slots.reduce((d, slot) => (get(from, slot) === undefined ? d : put(d, slot, get(from, slot))), draft);
      if (!isValid(next)) continue;
      last = next;
      if (isFree(next)) yield next;
    }
    const slot = slots.at(-1);
    if (slot === undefined) return;
    // Thousands can be taken, so each is only written into a copy to see whether it is free
    const probe = { value: last.value === undefined ? undefined : (JSON.parse(JSON.stringify(last.value)) as unknown), headers: { ...last.headers } };
    const write = (id: unknown) => {
      if ("header" in slot) probe.headers[slot.header] = String(id);
      else (at(probe.value, slot.path.slice(0, -1)) as Record<string, unknown>)[slot.path.at(-1) as string] = id;
    };
    const isFreeId = (id: unknown) => {
      write(id);
      return isFree(probe);
    };
    for (const id of counted(get(last, slot), "path" in slot ? this.stepAt(status, slot.path) : 1, number, isFreeId, (id) => isValid(put(last, slot, id)))) yield put(last, slot, id);
  }

  /** Where the answer has no id, only its `Location` can say where the resource is. */
  private createAt(creation: Creation, inPath: Place | undefined, request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { session, responses, places, label, method, wanted } = this.s;
    const number = session.next(label);
    const seed = (n: number) => (wanted.seed + number + n * 1_000_003) % 4294967296;
    let answer = this.usual(request, like, { seed: seed(0) });
    if (!isGood(answer)) return answer;
    const sent = like?.value;
    const { names } = this.described(this.coreSchemas);
    const name = idAmong(creation.at, [...names.keys()]);
    const own = (name === undefined ? undefined : names.get(name)) ?? [];
    const query = pairsOf(request.query);
    const valuesOf = (id: unknown) => valuesFor(creation, { request, method, path, answer, value: { [namesIn(creation.at).at(-1) as string]: id }, sent, query });
    const isFree = (id: unknown) => {
      const values = valuesOf(id);
      return !("lost" in values) && session.get(keyOf(creation.at, values)) === undefined;
    };
    // The resource can have a text where the path has a number
    const isValid = (id: unknown) => own.every((s) => places.schemas.validate(s, id, "output").every((e) => e.unchecked === true)) && (inPath === undefined || this.asIn([inPath], String(id)) !== undefined);

    // The client can choose it, or else it is made
    const core = isObj(sent) ? this.partsOf(sent)?.core : undefined;
    const theirs = name !== undefined && core !== undefined && Object.hasOwn(core, name) && this.sendable(mediaType(request.headers["content-type"]) ?? "")(name) ? core[name] : undefined;
    const isChosen = theirs !== undefined && isValid(theirs) && !("lost" in valuesOf(theirs));
    const id = isChosen ? theirs : this.newId([...own, ...(inPath === undefined ? [] : [inPath])], number, seed, isFree, isValid);
    const values = valuesOf(id);
    if ("lost" in values) return warned(answer, `The mock can't make an id for what ${label} made, so it doesn't remember it`);
    if (isChosen && !isFree(id)) {
      if (responses.has(409)) return responses.error(request, 409, "There is one already", "the session has this resource already");
      answer = warned(answer, "The session had this resource already, and now has the new one");
    }
    const located = this.located(answer, request, `${this.base(request)}${creation.address(values)}`);
    // The contract wants something else there, so nobody would find it
    if (located.headers === answer.headers) return located;
    const { draft, lost: unfit } = this.overlaid({ value: parsed(answer.body), headers: located.headers }, [], answer.status, sent);
    const said = this.addressed(creation.at, values, this.resourceOf(answer.status, sent, draft.value));
    const inner = this.core(said);
    const { value, lost } = this.completed(creation.at, values, name !== undefined && isObj(said) && isObj(inner) ? this.wrapped(said, { ...inner, [name]: id }) : said);
    if (!session.set(keyOf(creation.at, values), JSON.stringify(value))) return full();
    const shown = draft.value === undefined ? located : { ...located, body: `${JSON.stringify(draft.value, null, 2)}\n` };
    return this.told(request.body !== "" && sent === undefined ? warned(shown, UNREAD, "body") : shown, [...new Set([...unfit, ...lost])].filter((key) => key !== name), sent);
  }

  /** An id that is free, and right for the resource and its path. Undefined if none is found. */
  private newId(schemas: readonly Place[], number: number, seed: (n: number) => number, isFree: (id: unknown) => boolean, isValid: (id: unknown) => boolean): unknown {
    const { schemas: all } = this.s.places;
    const step = stepIn(schemas, this.s.places);
    const starts = schemas.length === 0 ? [String(number)] : schemas.flatMap((s) => Array.from({ length: MOST_TRIES }, (_, n) => all.generate(s, { seed: seed(n), direction: "output", prefer: "generated" }).value));
    // One of the two can have a number, and the other its text
    const both = starts.flatMap((v) => [v, ...(typeof v === "number" ? [String(v)] : typeof v === "string" && /^-?(?:0|[1-9]\d{0,14})$/.test(v) ? [Number(v)] : [])]);
    const found = both.find((v) => isValid(v) && isFree(v));
    if (found !== undefined) return found;
    for (const start of both.filter(isValid)) {
      const [id] = counted(start, step, number, isFree, isValid);
      if (id !== undefined) return id;
    }
    return undefined;
  }

  /** With the values of its address, whatever it says itself. */
  private addressed(where: string, values: readonly string[], said: unknown): unknown {
    const core = this.core(said);
    return isObj(said) && isObj(core) ? this.wrapped(said, this.placedAt(where, values, core, true)) : said;
  }

  /** By how much a number has to grow to be right again. */
  private stepAt(status: number, path: readonly string[]): number {
    const schema = this.s.responses.schemaOf(status);
    const found = path.reduce<readonly Place[]>((all, name) => this.described(all).names.get(name) ?? [], schema === undefined ? [] : [schema]);
    return stepIn(found, this.s.places);
  }

  private validFor(status: number): (draft: Draft) => boolean {
    const { places, responses, check } = this.s;
    const schema = responses.schemaOf(status);
    return ({ value, headers }) =>
      (schema === undefined || value === undefined || places.schemas.validateExample(schema, value, "output").every((e) => e.unchecked === true)) &&
      Object.entries(headers).every(([name, text]) => {
        const place = responses.headerOf(status, name);
        return place === undefined || check.wrongHeader(name, place, text).wrong.length === 0;
      });
  }

  /** What is before the paths of the contract, such as "/v1". */
  private base(request: MockRequest): string {
    const parts = request.path.split("/");
    return parts.slice(0, Math.max(0, parts.length - this.s.path.split("/").length + 1)).join("/");
  }

  /** Where the new one is, if the contract allows such an address. */
  private located(answer: MockAnswer, request: MockRequest, address: string): MockAnswer {
    const place = this.s.responses.headerOf(answer.status, "location");
    const host = request.headers["host"] ?? "";
    // `format: uri` needs a whole one
    const allowed = [address, ...(/^[\w.:[\]-]+$/.test(host) ? [`http://${host}${address}`] : [])].find((a) => place === undefined || this.s.check.wrongHeader("location", place, a).wrong.length === 0);
    return allowed === undefined ? warned(answer, "The contract doesn't allow the address of the new resource as Location, so that header is about something else") : { ...answer, headers: { ...answer.headers, location: allowed } };
  }

  private use(where: string, request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { session, responses, method, role } = this.s;
    const values = namesIn(where).map((name) => path.get(name) ?? "");
    const key = keyOf(where, values);
    const json = session.get(key);
    if (json === undefined) return method === "PUT" && role.puts === true ? this.put(key, where, values, request, like) : responses.error(request, 404, "Not found", "the session has no such resource");
    const before = parsed(json);
    if (method === "PUT" || method === "PATCH") return this.change(key, where, values, before, request, like);
    const answer = this.show(request, like, before);
    if (method === "DELETE" && isGood(answer)) session.delete(key);
    return answer;
  }

  /** A PUT where nothing was: what the client sent is the resource, and not an example. */
  private put(key: string, where: string, values: readonly string[], request: MockRequest, like: Like | undefined): MockAnswer {
    const { session, responses } = this.s;
    const code = responses.has(201) ? 201 : undefined;
    const usual = this.usual(request, like, code === undefined ? {} : { code });
    if (!isGood(usual)) return usual;
    if (request.body !== "" && like?.value === undefined) return warned(usual, UNREAD, "body");
    const said = isObj(like?.value) ? this.placed({}, like.value) : (like?.value ?? {});
    const core = this.core(said);
    const { value, lost } = this.completed(where, values, this.addressed(where, values, said));
    const shown = this.show(request, like, value, code);
    if (!isGood(shown)) return shown;
    const now = this.core(value);
    const id = isObj(core) ? idAmong(where, Object.keys(core)) : undefined;
    const moved = isObj(core) && isObj(now) ? [...new Set([...(id === undefined ? [] : [id]), ...namesIn(where)])].filter((name) => Object.hasOwn(core, name) && now[name] !== core[name] && !lost.includes(name)) : [];
    const answer = this.told(moved.length > 0 ? warned(shown, `The mock sets ${quoted(moved)} to what the address says`, "body") : shown, lost, like?.value);
    if (!session.set(key, JSON.stringify(value))) return full();
    return answer.status === 201 && headerOf(answer.headers, "location") !== undefined ? this.located(answer, request, request.path) : answer;
  }

  private change(key: string, where: string, values: readonly string[], before: unknown, request: MockRequest, like: Like | undefined): MockAnswer {
    const { method, responses } = this.s;
    const type = mediaType(request.headers["content-type"]) ?? "";
    const old = this.core(before);
    if (method === "PATCH" && Array.isArray(like?.value) && isObj(before) && isObj(old) && /json-patch/.test(type)) {
      const patched = this.operated(before, old, like.value, request);
      return "answer" in patched ? patched.answer : this.keep(key, where, values, old, patched.whole, undefined, request, like);
    }
    const sent = isObj(like?.value) ? this.partsOf(like.value) : undefined;
    if (sent === undefined || !isObj(before) || !isObj(old) || /json-patch/.test(type)) {
      return warned(this.show(request, like, before, responses.notNew()), "The mock can't use this body to change the resource, so it stays as it was", "body");
    }
    return this.keep(key, where, values, old, method === "PATCH" ? this.patched(before, this.wrapped(sent.around, sent.core)) : this.replaced(before, old, sent, type), sent.core, request, like);
  }

  /** The resource after a JSON Patch. The contract can't say which values it may have, so what comes out has to fit. */
  private operated(before: Obj, old: Obj, patch: readonly unknown[], request: MockRequest): { readonly whole: unknown } | { readonly answer: MockAnswer } {
    const { responses, role } = this.s;
    const { wrapper, shown } = role;
    const { names } = this.described(this.coreSchemas);
    const around = this.described(shown === undefined ? [] : [shown]).names;
    /** Whether a path starts at what is around the resource, and not at the resource itself. */
    const isOuter = (o: Obj, pointer: unknown) => {
      const first = typeof pointer === "string" ? pathOf(pointer)[0] : undefined;
      if (first === undefined) return pointer === "" && isObj(o["value"]) && Object.hasOwn(o["value"], wrapper as string);
      return first === wrapper || (!names.has(first) && !Object.hasOwn(old, first) && (Object.hasOwn(before, first) || around.has(first)));
    };
    const isInner = wrapper !== undefined && !patch.some((o) => isObj(o) && (isOuter(o, o["path"]) || isOuter(o, o["from"])));
    const refused = (status: 409 | 422, reason: string) => ({ answer: responses.error(request, status, "The patch can't be applied", reason) });
    const patched = jsonPatch(isInner ? old : before, patch);
    if ("wrong" in patched) return refused(patched.wrong === "state" ? 409 : 422, patched.reason);
    const whole = isInner ? this.wrapped(before, patched.value) : patched.value;
    const core = this.core(whole);
    if (!isObj(whole) || !isObj(core)) return refused(422, "the resource has to stay an object");
    if (isDeep(whole)) return refused(422, "the resource would be too deep for the mock");
    const fixed = this.readOnlyIn(this.coreSchemas, old, core);
    if (fixed !== undefined) return refused(422, `${shownAt(fixed)} is read-only and must not be changed`);
    // Something can have been wrong before
    const wrong = (value: unknown) => this.errors(value).filter((e) => e.unchecked !== true && e.keyword !== "writeOnly");
    const errors = wrong(whole);
    const known = new Set(errors.length === 0 ? [] : wrong(before).map((e) => `${e.keyword} ${nameAt(e.instancePointer)} ${e.message}`));
    const first = errors.find((e) => !known.has(`${e.keyword} ${nameAt(e.instancePointer)} ${e.message}`));
    return first === undefined ? { whole } : refused(422, `the resource wouldn't fit the contract: ${first.instancePointer.length === 0 ? "" : `${shownAt(first.instancePointer)}: `}${first.message}`);
  }

  /** The first read-only property that isn't as before. Those in lists don't count, as items can move. */
  private readOnlyIn(schemas: readonly Place[], was: Obj, is: Obj, above: readonly string[] = []): readonly string[] | undefined {
    const { names } = this.described(schemas);
    for (const name of new Set([...Object.keys(was), ...Object.keys(is)])) {
      const own = names.get(name);
      const [a, b] = [at(was, [name]), at(is, [name])];
      if (own === undefined || isEqual(a, b)) continue;
      if (this.isReadOnly(own)) return [...above, name];
      if (!isObj(a) || !isObj(b)) continue;
      // Parts of an `allOf` can lead to the same schema, at each depth again
      const inner = [...new Map(own.map((p) => this.s.places.at(p) ?? p).map((p) => [p.value, p])).values()];
      const found = this.readOnlyIn(inner, a, b, [...above, name]);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** Also next to a `$ref`. */
  private isReadOnly(all: readonly Place[] | undefined): boolean {
    return (all ?? []).some((p) => flag(p, "readOnly") || flag(this.s.places.at(p), "readOnly"));
  }

  /** Remembers the changed resource. `sent`: what the client said about it. */
  private keep(key: string, where: string, values: readonly string[], old: Obj, whole: unknown, sent: Obj | undefined, request: MockRequest, like: Like | undefined): MockAnswer {
    const { session, responses } = this.s;
    // It stays at its address
    const id = idAmong(where, Object.keys(old));
    const changed = this.core(whole);
    const fixed = [...(id === undefined ? [] : [id]), ...namesIn(where).slice(0, -1).filter((name, i) => name !== id && Object.hasOwn(old, name) && String(old[name]) === values[i])];
    const moved = isObj(changed) ? fixed.filter((name) => changed[name] !== old[name]) : [];
    const { value: next, lost } = this.completed(where, values, moved.length > 0 && isObj(whole) && isObj(changed) ? this.wrapped(whole, { ...changed, ...Object.fromEntries(moved.map((name) => [name, old[name]])) }) : whole);
    const shown = this.show(request, like, next, responses.notNew());
    if (!isGood(shown)) return shown;
    const answer = this.told(shown, lost, like?.value);
    if (!session.set(key, JSON.stringify(next))) return full();
    const told = moved.filter((name) => sent === undefined || Object.hasOwn(sent, name));
    return told.length > 0 ? warned(answer, `The mock keeps ${quoted(told)} as before, as the resource stays at its address`, "body") : answer;
  }

  /** The resource itself, without what is around it. */
  private core(value: unknown): unknown {
    const { wrapper } = this.s.role;
    return wrapper === undefined ? value : at(value, [wrapper]);
  }

  private wrapped(around: Obj, core: unknown): unknown {
    const { wrapper } = this.s.role;
    return wrapper === undefined ? core : { ...around, [wrapper]: core };
  }

  /** The schemas of the resource itself: a wrapper can be described more than once, in the parts of an `allOf`. */
  private get coreSchemas(): readonly Place[] {
    const { shown, wrapper } = this.s.role;
    if (shown === undefined) return [];
    return wrapper === undefined ? [shown] : (this.described([shown]).names.get(wrapper) ?? []);
  }

  /** Whether the schema of an answer has only properties of the resource. */
  private isPart(schema: Place): boolean {
    const [own, shown] = [this.described(this.coresOf(schema)).names, this.described(this.coreSchemas).names];
    return own.size > 0 && [...own.keys()].every((name) => shown.has(name));
  }

  /** What an answer says about the resource itself, if it is wrapped as when it is shown. */
  private coresOf(schema: Place): readonly Place[] {
    const { wrapper } = this.s.role;
    return wrapper === undefined ? [schema] : (this.described([schema]).names.get(wrapper) ?? []);
  }

  private described(schemas: readonly Place[]): { readonly names: ReadonlyMap<string, readonly Place[]>; readonly open: boolean } {
    const all = schemas.map((s) => descriptionsOf(this.s.places).of(s));
    const names = new Map<string, readonly Place[]>();
    for (const one of all) for (const [name, own] of one.names) names.set(name, [...(names.get(name) ?? []), ...own]);
    return { names, open: all.every((d) => d.open) };
  }

  /** With everything that the resource needs, so that each request shows the same. What must not be shown stays in it. */
  private completed(where: string, values: readonly string[], value: unknown): { readonly value: unknown; readonly lost: readonly string[] } {
    const { places, role, wanted } = this.s;
    const { shown } = role;
    if (shown === undefined) return { value, lost: [] };
    const core = this.core(value);
    const own = isObj(value) && isObj(core) ? this.wrapped(value, this.placedAt(where, values, core)) : value;
    const check = (v: unknown) => this.errors(v).filter((e) => e.keyword !== "writeOnly");
    const mended = mend(own, check, () => places.schemas.generate(shown, { seed: wanted.seed, direction: "output", prefer: "generated", like: { value: own } }).value);
    if (mended === undefined) return { value: own, lost: [] };
    const [was, is] = [this.core(own), this.core(mended.value)];
    return { value: mended.value, lost: isObj(was) && isObj(is) ? Object.keys(was).filter((key) => !isWithin(was[key], is[key])) : [] };
  }

  /** Says which values of the client didn't fit the resource. */
  private told(answer: MockAnswer, lost: readonly string[], value: unknown): MockAnswer {
    const sent = isObj(value) ? this.partsOf(value)?.core : undefined;
    const names = lost.filter((name) => sent !== undefined && Object.hasOwn(sent, name));
    if (names.length === 0) return answer;
    return warned(answer, `What was sent for ${names.slice(0, 5).map((n) => JSON.stringify(n)).join(", ")}${names.length > 5 ? " and others" : ""} doesn't fit the schema of the resource, so the mock changed it`, "body");
  }

  /** With what its address says, where it says nothing itself: its id, and what it belongs to. */
  private placedAt(where: string, values: readonly string[], core: Obj, isForced = false): Obj {
    const { names } = this.described(this.coreSchemas);
    const parts = namesIn(where);
    const id = idAmong(where, [...names.keys()]);
    const out = new Map(Object.entries(core));
    for (const [i, name] of parts.entries()) {
      // The `id` of "/orders/{id}/items/{itemId}" is that of the order, and not of the item
      const own = i === parts.length - 1 ? id : name === id ? undefined : name;
      const property = own === undefined ? undefined : names.get(own);
      if (own === undefined || property === undefined || (Object.hasOwn(core, own) && (!isForced || String(core[own]) === values[i] || (own !== name && !meansId(where))))) continue;
      const written = this.asIn(property, values[i] ?? "");
      if (written !== undefined) out.set(own, written);
    }
    return Object.fromEntries(out);
  }

  /** A text of a path as a schema has it: a number can be the same. */
  private asIn(schemas: readonly Place[], value: string): unknown {
    return [value, ...(/^-?(?:0|[1-9]\d{0,14})$/.test(value) ? [Number(value)] : [])].find((v) => schemas.every((s) => this.s.places.schemas.validate(s, v, "output").length === 0));
  }

  private patched(before: Obj, patch: unknown): unknown {
    const gone: PointerSegment[][] = [];
    let next = mergePatch(before, patch, gone);
    let wrong = gone.length === 0 ? 0 : this.wrongIn(next);
    for (const path of gone.slice(0, MOST_NULLS)) {
      if (wrong === 0) break;
      // `null` is a value of its own there, or else the property can't go
      const above = at(next, path.slice(0, -1));
      const [first, second] = [null, at(before, path)].map((value) => {
        const other = withAt(next, path.slice(0, -1), { ...(above as Obj), [path.at(-1) as string]: value });
        return { other, left: this.wrongIn(other) };
      }) as [{ other: unknown; left: number }, { other: unknown; left: number }];
      const best = second.left < first.left ? second : first;
      if (best.left < wrong) [next, wrong] = [best.other, best.left];
    }
    return next;
  }

  /** What a PUT leaves out is gone, unless the client can't send it, or the resource needs it. */
  private replaced(before: Obj, old: Obj, sent: Parts, type: string): unknown {
    const { wrapper } = this.s.role;
    const whole = (core: unknown) => this.wrapped({ ...before, ...sent.around }, core);
    const canSend = this.sendable(type);
    const all: Obj = { ...old, ...sent.core };
    const free = Object.keys(old).filter((key) => !Object.hasOwn(sent.core, key) && canSend(key));
    if (free.length === 0) return whole(all);
    // Something can be missing or wrong, too, that the client can't change
    const [missing, wrong] = [this.missing(whole(all)), this.wrongIn(whole(all))];
    const isFine = (core: Obj) => this.wrongIn(whole(core)) <= wrong && [...this.missing(whole(core))].every((m) => missing.has(m));
    const none = new Set(free);
    const needed = this.missing(whole(Object.fromEntries(Object.entries(all).filter(([key]) => !none.has(key)))));
    const top = wrapper === undefined ? [] : [wrapper];
    return whole(leaveOut(all, free.filter((key) => !needed.has(nameAt([...top, key]))), isFine));
  }

  /** Which properties of the resource can be in a request. */
  private sendable(type: string): (name: string) => boolean {
    const { places, check, role } = this.s;
    // The fields of a form are parameters in 2.0
    const fields = new Set(check.parameters.filter((p) => p.in === "formData").map((p) => p.name));
    const media = check.mediaFor(type === "" ? undefined : type);
    const schema = media && places.at(media.place, "schema");
    const whole = schema === undefined ? [] : [schema];
    const inner = role.wrapper === undefined ? undefined : this.described(whole).names.get(role.wrapper);
    const { names, open } = this.described(inner ?? whole);
    const { names: shown } = this.described(this.coreSchemas);
    return (name) => fields.has(name) || (names.has(name) ? !this.isReadOnly(names.get(name)) : schema !== undefined && open && !this.isReadOnly(shown.get(name)));
  }

  /** How much of a value isn't as the resource has to be. */
  private wrongIn(value: unknown): number {
    return this.errors(value).filter((e) => e.unchecked !== true).length;
  }

  private errors(value: unknown) {
    const { places, role } = this.s;
    return role.shown === undefined ? [] : places.schemas.validate(role.shown, value, "output");
  }

  /** The places of properties that the resource needs and doesn't have. */
  private missing(value: unknown): ReadonlySet<string> {
    return new Set(this.errors(value).flatMap((e) => (e.keyword === "required" ? [nameAt([...e.instancePointer, nameIn(e.message) ?? ""])] : [])));
  }

  /** The resource, if that is what the operation answers with. Others say something about it, such as `{ "deleted": true }`. */
  private show(request: MockRequest, like: Like | undefined, value: unknown, code?: number): MockAnswer {
    const { responses, method, wanted } = this.s;
    const more = code === undefined ? {} : { code };
    const usual = this.usual(request, like, more);
    if (method !== "GET" && method !== "HEAD" && !this.isSame(usual.status)) return usual;
    return responses.answer(request, { ...wanted, dynamic: false, ...more }, { ...(like !== undefined ? { like } : {}), stored: { value } });
  }

  /** Whether an answer has the resource: the same schema, or one with the same names. */
  private isSame(status: number): boolean {
    const { responses, role } = this.s;
    const [a, b] = [responses.schemaOf(status), role.shown];
    if (a === undefined || b === undefined) return false;
    if (a.value === b.value) return true;
    const haveSame = (x: readonly Place[], y: readonly Place[]) => {
      const [own, shown] = [this.described(x).names, this.described(y).names];
      return own.size > 0 && own.size === shown.size && [...own.keys()].every((name) => shown.has(name));
    };
    return haveSame([a], [b]) && (role.wrapper === undefined || haveSame(this.described([a]).names.get(role.wrapper) ?? [], this.coreSchemas));
  }

  /** What was made: the answer, or if that only says something about it, such as its id, also what was sent. */
  private resourceOf(status: number, sent: unknown, answer: unknown): unknown {
    if (answer !== undefined && this.isSame(status)) return answer;
    // Only an id, or a list
    if (!isObj(answer) && !isObj(sent) && (answer ?? sent) !== undefined) return answer ?? sent;
    return this.placed(isObj(answer) ? answer : {}, isObj(sent) ? sent : {});
  }

  /** What was sent, where the resource has it, and with what the answer says. */
  private placed(answer: Obj, sent: Obj): unknown {
    const [said, given] = [answer, sent].map((value) => this.partsOf(value) ?? { core: {}, around: {} }) as [Parts, Parts];
    // An example of the answer is about another one, but the new id is only there
    const { creates } = this.s.role;
    const id = creates === undefined ? undefined : idAmong(creates.at, Object.keys(said.core));
    return this.wrapped({ ...said.around, ...given.around }, { ...said.core, ...given.core, ...(id === undefined ? {} : { [id]: said.core[id] }) });
  }

  /** What a body says of the resource, which can be wrapped there or not. A real service passes over names that it doesn't know. Undefined if it knows none. */
  private partsOf(value: Obj): Parts | undefined {
    const { shown, wrapper } = this.s.role;
    if (wrapper === undefined || !isObj(value[wrapper])) {
      const core = this.knownIn(this.coreSchemas, value);
      return Object.keys(core).length === 0 && Object.keys(value).length > 0 ? undefined : { core, around: {} };
    }
    const { [wrapper]: inner, ...around } = this.knownIn(shown === undefined ? [] : [shown], value);
    return { core: this.knownIn(this.coreSchemas, inner as Obj), around };
  }

  private knownIn(schemas: readonly Place[], value: Obj): Obj {
    const { names, open } = this.described(schemas);
    return open || names.size === 0 ? value : Object.fromEntries(Object.entries(value).filter(([name]) => names.has(name)));
  }
}

const quoted = (names: readonly string[]) => names.map((name) => JSON.stringify(name)).join(" and ");
const shownAt = (path: readonly PointerSegment[]) => JSON.stringify(path.map((key) => `/${key}`).join(""));
const nameAt = (path: readonly PointerSegment[]) => JSON.stringify(path.map(String));

/** Whether something is still there: more can have been added to it. */
function isWithin(value: unknown, other: unknown): boolean {
  if (typeof value !== "object" || value === null) return value === other;
  if (typeof other !== "object" || other === null) return false;
  return Object.entries(value).every(([key, v]) => Object.hasOwn(other, key) && isWithin(v, (other as Obj)[key]));
}

/** By how much a number has to grow to be right again. */
function stepIn(schemas: readonly Place[], places: Places): number {
  const steps = schemas.flatMap((p) => {
    const step = isObj(p.value) ? places.at(p)?.value : undefined;
    return isObj(step) && typeof step["multipleOf"] === "number" && step["multipleOf"] > 0 ? [step["multipleOf"]] : [];
  });
  return steps[0] ?? 1;
}

/** Other ids that are free and right, made from one by counting. */
function* counted(from: unknown, step: number, number: number, isFree: (id: unknown) => boolean, isValid: (id: unknown) => boolean): Generator<unknown, undefined> {
  let taken = 0;
  for (const { make, most } of countedFrom(from, step)) {
    let wrong = 0;
    const first = Math.max(1, number);
    for (let n = first; n < first + most && taken < MOST_TAKEN && wrong < MOST_TRIES; n++) {
      const id = make(n);
      if (!isFree(id)) taken++;
      else if (isValid(id)) yield id;
      else wrong++;
    }
  }
  return undefined;
}

/** Ways to make other ids from one, as its schema can have a limit or a pattern. */
function countedFrom(id: unknown, step: number): { readonly make: (n: number) => unknown; readonly most: number }[] {
  const endless = (make: (n: number) => unknown) => ({ make, most: Infinity });
  if (typeof id === "number") return [endless((n) => id + n * step), endless((n) => n * step), endless((n) => id - n * step)];
  if (typeof id !== "string") return [];
  let end = id.length;
  while (end > 0 && !isDigit(id[end - 1])) end--;
  let start = end;
  while (start > 0 && isDigit(id[start - 1])) start--;
  const digits = id.slice(start, end);
  const most = 10 ** digits.length;
  return [
    endless((n) => (id.includes("@") ? id.replace("@", () => `-${n}@`) : `${id}-${n}`)),
    // "ORD-0017" goes on with "ORD-0018"
    ...(digits.length > 0 && digits.length < 16 ? [{ make: (n: number) => `${id.slice(0, start)}${String((Number(digits) + n) % most).padStart(digits.length, "0")}${id.slice(end)}`, most }, endless((n) => `${id.slice(0, start)}${Number(digits) + n}${id.slice(end)}`)] : []),
    endless((n) => `${id.slice(0, Math.max(0, id.length - String(n).length))}${n}`),
    endless((n) => letters(n).padStart(id.length, "a")),
  ];
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

/** 0 is "a", 25 is "z" and 26 is "ba". */
function letters(n: number): string {
  let out = "";
  for (let left = n; left > 0 || out === ""; left = Math.floor(left / 26)) out = String.fromCharCode(97 + (left % 26)) + out;
  return out;
}
