/** Answers one request with what its session remembers, and remembers what the request changes. */
import type { Like, MockAnswer, MockRequest, MockSession, PointerSegment } from "@apiward/engine";
import { at, leaveOut, mergePatch, withAt } from "./json.ts";
import { flag, isObj, type Obj, type Place, type Places } from "./place.ts";
import { pairsOf } from "./read.ts";
import { headerOf, mediaType, type RequestCheck } from "./request.ts";
import { problem, type Responses } from "./response.ts";
import { decoded } from "./route.ts";
import { about, idIn, keyOf, namesIn, parsed, slotsOf, valuesFor, type Creation, type Made, type Role, type Slot } from "./state.ts";
import { descriptionsOf } from "./unknown.ts";

export interface Situation {
  readonly places: Places;
  readonly check: RequestCheck;
  readonly responses: Responses;
  readonly role: Role;
  readonly session: MockSession;
  readonly wanted: { readonly dynamic: boolean; readonly seed: number };
  readonly method: string;
  readonly label: string;
}

/** An answer to a POST, before it is sent. */
interface Draft {
  readonly value: unknown;
  readonly headers: MockAnswer["headers"];
}

/** Other data for a resource whose place is taken, before the mock counts: a schema can have only a few words or numbers. */
const MOST_TRIES = 3;
/** More than a session can have. */
const MOST_COUNTED = 20_000;
/** Places where `null` was sent, each a question to the schema. */
const MOST_NULLS = 30;

const isGood = (a: MockAnswer) => a.status >= 200 && a.status < 300 && a.reason === undefined;
const warned = (a: MockAnswer, message: string, where?: string): MockAnswer => ({ ...a, warnings: [...(a.warnings ?? []), about(message, where)] });
const full = () => problem(507, "The mock can't remember more", "the session has as many resources as the mock remembers; DELETE /__sessions/<name> makes it forget them");

export class Memory {
  private readonly s: Situation;

  constructor(situation: Situation) {
    this.s = situation;
  }

  answer(request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { role } = this.s;
    if (role.creates !== undefined) return this.create(role.creates, request, path, like);
    return role.at === undefined ? this.usual(request, like) : this.use(role.at, request, path, like);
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
    // An example is the same each time, but the second order is another one. Unless the client chose the id itself
    const isChosen = slots.some((s) => "path" in s && at(sent, s.path) !== undefined && at(sent, s.path) === at(draft.value, s.path));
    if (!isFree(values) && !isChosen) {
      for (const next of this.others(draft, slots, answer.status, number, (n) => this.usual(request, like, { seed: seed(n), dynamic: true, code: answer.status }), (d) => {
        const v = valuesOf(d);
        return !("lost" in v) && isFree(v);
      })) {
        [draft, values] = [next, valuesOf(next) as readonly string[]];
        break;
      }
    }
    if (!isFree(values)) {
      if (responses.has(409)) return responses.error(request, 409, "There is one already", "the session has this resource already");
      answer = warned(answer, "The session had this resource already, and now has the new one");
    }
    if (!session.set(keyOf(creation.at, values), JSON.stringify(this.resourceOf(answer.status, sent, draft.value)))) return full();
    answer = { ...answer, headers: draft.headers, ...(draft.value !== undefined ? { body: `${JSON.stringify(draft.value, null, 2)}\n` } : {}) };
    const isSaid = headerOf(answer.headers, "location") !== undefined && !slots.some((s) => "header" in s && s.header === "location");
    return creation.isBelow && isSaid ? this.located(answer, `${request.path.replace(/\/$/, "")}/${encodeURIComponent(values.at(-1) as string)}`) : answer;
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
    const start = slot && get(last, slot);
    if (slot === undefined || (typeof start !== "string" && typeof start !== "number")) return;
    let wrong = 0;
    for (let n = Math.max(1, number); n < number + MOST_COUNTED && wrong < MOST_TRIES; n++) {
      const next = put(last, slot, typeof start === "number" ? start + n : `${start}-${n}`);
      if (!isFree(next)) continue;
      if (isValid(next)) yield next;
      else wrong++;
    }
  }

  private validFor(status: number): (draft: Draft) => boolean {
    const { places, responses, check } = this.s;
    const schema = responses.schemaOf(status);
    return ({ value, headers }) =>
      (schema === undefined || value === undefined || places.schemas.validateExample(schema, value, "output").length === 0) &&
      Object.entries(headers).every(([name, text]) => {
        const place = responses.headerOf(status, name);
        return place === undefined || check.wrongHeader(name, place, text).wrong.length === 0;
      });
  }

  /** Where the new one is, if the contract allows such an address. */
  private located(answer: MockAnswer, address: string): MockAnswer {
    const place = this.s.responses.headerOf(answer.status, "location");
    return place !== undefined && this.s.check.wrongHeader("location", place, address).wrong.length > 0 ? answer : { ...answer, headers: { ...answer.headers, location: address } };
  }

  private use(where: string, request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { session, responses, method, role } = this.s;
    const key = keyOf(where, namesIn(where).map((name) => decoded(path.get(name) ?? "")));
    const json = session.get(key);
    if (json === undefined) return method === "PUT" && role.puts === true ? this.put(key, request, like) : responses.error(request, 404, "Not found", "the session has no such resource");
    const before = parsed(json);
    if (method === "PUT" || method === "PATCH") return this.change(key, where, before, request, like);
    const answer = this.show(request, like, before);
    if (method === "DELETE" && isGood(answer)) session.delete(key);
    return answer;
  }

  /** A PUT where nothing was: what the client sent is the resource, and not an example. */
  private put(key: string, request: MockRequest, like: Like | undefined): MockAnswer {
    const { session, responses } = this.s;
    const code = responses.has(201) ? 201 : undefined;
    const usual = this.usual(request, like, code === undefined ? {} : { code });
    if (!isGood(usual)) return usual;
    const value = isObj(like?.value) ? this.placed({}, like.value) : (parsed(usual.body) ?? like?.value ?? {});
    const answer = this.show(request, like, value, code);
    if (!isGood(answer)) return answer;
    // With what the mock added, such as the time
    const stored = this.isSame(answer.status) ? parsed(answer.body) : value;
    return session.set(key, JSON.stringify(stored)) ? answer : full();
  }

  private change(key: string, where: string, before: unknown, request: MockRequest, like: Like | undefined): MockAnswer {
    const { session, method, responses } = this.s;
    const sent = like?.value;
    const type = mediaType(request.headers["content-type"]) ?? "";
    const part = isObj(sent) ? this.partFor(sent) : undefined;
    const old = part?.at === undefined ? before : at(before, [part.at]);
    if (!isObj(sent) || part === undefined || !isObj(old) || /json-patch/.test(type)) {
      return warned(this.show(request, like, before, responses.notNew()), "The mock can't use this body to change the resource, so it stays as it was", "body");
    }
    const known = Object.fromEntries(Object.entries(sent).filter(([name]) => part.has(name)));
    const whole = (value: unknown) => (part.at === undefined ? value : withAt(before, [part.at], value));
    const next = whole(method === "PATCH" ? this.patched(old, known, whole, part.at) : this.replaced(old, known, whole, idIn(where, old), type));
    const answer = this.show(request, like, next, responses.notNew());
    if (!isGood(answer)) return answer;
    return session.set(key, JSON.stringify(next)) ? answer : full();
  }

  private patched(old: Obj, sent: Obj, whole: (value: unknown) => unknown, part: string | undefined): unknown {
    const gone: PointerSegment[][] = [];
    let next = mergePatch(old, sent, gone);
    if (gone.length === 0) return next;
    const top = part === undefined ? [] : [part];
    const needed = this.missing(whole(next));
    for (const path of gone.slice(0, MOST_NULLS)) {
      if (!needed.has(nameAt([...top, ...path.slice(0, -1)], JSON.stringify(path.at(-1))))) continue;
      // `null` is a value of its own there, or else the property can't go
      const above = at(next, path.slice(0, -1));
      const put = (value: unknown) => withAt(next, path.slice(0, -1), { ...(above as Obj), [path.at(-1) as string]: value });
      const isAllowed = !this.errors(whole(put(null))).some((e) => nameAt(e.instancePointer) === nameAt([...top, ...path]));
      next = put(isAllowed ? null : at(old, path));
    }
    return next;
  }

  /** What a PUT leaves out is gone, unless it is the id, the client can't send it, or the resource needs it. */
  private replaced(old: Obj, sent: Obj, whole: (value: unknown) => unknown, id: string | undefined, type: string): unknown {
    const { places, check } = this.s;
    const media = check.mediaFor(type === "" ? undefined : type);
    const schema = media && places.at(media.place, "schema");
    const names = schema && descriptionsOf(places).of(schema).names;
    const canSend = (key: string) => names?.has(key) === true && !(names.get(key) ?? []).some((p) => flag(places.at(p), "readOnly"));
    const all: Obj = { ...old, ...sent };
    // Something else can be missing, too, that the client can't send
    const before = this.missing(whole(all));
    return leaveOut(all, Object.keys(old).filter((key) => !Object.hasOwn(sent, key) && key !== id && canSend(key)), (less) => [...this.missing(whole(less))].every((m) => before.has(m)));
  }

  private errors(value: unknown) {
    const { places, role } = this.s;
    return role.shown === undefined ? [] : places.schemas.validate(role.shown, value, "output");
  }

  /** The places of properties that the resource needs and doesn't have. */
  private missing(value: unknown): ReadonlySet<string> {
    return new Set(this.errors(value).flatMap((e) => (e.keyword === "required" ? [nameAt(e.instancePointer, e.message.slice(e.message.indexOf('"')))] : [])));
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
    const [a, b] = [this.s.responses.schemaOf(status), this.s.role.shown];
    if (a === undefined || b === undefined) return false;
    if (a.value === b.value) return true;
    const [own, shown] = [this.namesOf(a), this.namesOf(b)];
    return own.size > 0 && own.size === shown.size && [...own.keys()].every((name) => shown.has(name));
  }

  private namesOf(schema: Place): ReadonlyMap<string, readonly Place[]> {
    return descriptionsOf(this.s.places).of(schema).names;
  }

  /** What was made: the answer, or if that only says something about it, such as its id, also what was sent. */
  private resourceOf(status: number, sent: unknown, answer: unknown): unknown {
    if (answer !== undefined && this.isSame(status)) return answer;
    if (!isObj(sent)) return answer ?? sent ?? {};
    return isObj(answer) || answer === undefined ? this.placed(answer ?? {}, sent) : answer;
  }

  /** What was sent, where the resource has it, and with what the answer says. */
  private placed(answer: Obj, sent: Obj): Obj {
    const { role, places } = this.s;
    const part = this.partFor(sent) ?? { at: undefined, has: () => false };
    const known = Object.fromEntries(Object.entries(sent).filter(([name]) => part.has(name)));
    const described = role.shown === undefined ? undefined : descriptionsOf(places).of(role.shown);
    const said = Object.fromEntries(Object.entries(answer).filter(([name]) => described === undefined || described.open || described.names.size === 0 || described.names.has(name)));
    if (part.at === undefined) return { ...known, ...said };
    const inner = said[part.at];
    return { ...said, [part.at]: isObj(inner) ? { ...known, ...inner } : known };
  }

  /**
   * The part of the resource that a body is about: all of it, or one property, such as `data` of `{ "data": { … } }`. `has`
   * tells which names it has: a real service passes over others. Undefined if it is about nothing there.
   */
  private partFor(sent: Obj): { readonly at?: string; readonly has: (name: string) => boolean } | undefined {
    const { places, role } = this.s;
    if (role.shown === undefined) return { has: () => true };
    const { names, open } = descriptionsOf(places).of(role.shown);
    const keys = Object.keys(sent);
    if (names.size === 0 || keys.length === 0 || keys.some((key) => names.has(key))) return { has: (name) => open || names.size === 0 || names.has(name) };
    const inside = [...names].flatMap(([name, schemas]) => {
      const inner = new Set(schemas.flatMap((s) => [...this.namesOf(s).keys()]));
      return keys.some((key) => inner.has(key)) ? [{ at: name, has: (key: string) => inner.has(key) }] : [];
    });
    return inside.length === 1 ? inside[0] : open ? { has: () => true } : undefined;
  }
}

const nameAt = (path: readonly PointerSegment[], name = "") => `${JSON.stringify(path.map(String))} ${name}`;
