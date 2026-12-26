/** Answers one request with what its session remembers, and remembers what the request changes. */
import type { Like, MockAnswer, MockIssue, MockRequest, MockSession } from "@apiward/engine";
import { at, mergePatch, withAt, without } from "./json.ts";
import { flag, isObj, type Place, type Places } from "./place.ts";
import { headerOf, mediaType, type RequestCheck } from "./request.ts";
import { pairsOf } from "./read.ts";
import { MOST_LEFT_OUT, problem, type Responses } from "./response.ts";
import { decoded } from "./route.ts";
import { about, keyOf, namesIn, parsed, pointersOf, valuesFor, type Creation, type Made, type Role } from "./state.ts";
import { descriptionsOf } from "./unknown.ts";

export interface Situation {
  readonly places: Places;
  readonly check: RequestCheck;
  readonly responses: Responses;
  readonly role: Role;
  readonly session: MockSession;
  readonly seed: number;
  readonly method: string;
  readonly label: string;
}

/** Other data for a resource whose place is taken. After these, it takes that place. */
const MOST_TRIES = 20;
const isGood = (a: MockAnswer) => a.status >= 200 && a.status < 300 && a.reason === undefined;
const warned = (a: MockAnswer, message: string, where?: string): MockAnswer => ({ ...a, warnings: [...(a.warnings ?? []), about(message, where)] satisfies MockIssue[] });

export class Memory {
  private readonly s: Situation;

  constructor(situation: Situation) {
    this.s = situation;
  }

  answer(request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { role } = this.s;
    if (role.creates !== undefined) return this.create(role.creates, request, path, like);
    return role.at === undefined ? this.plain(request, like) : this.use(role.at, request, path, like);
  }

  private plain(request: MockRequest, like: Like | undefined, seed?: number, more: { readonly dynamic?: boolean; readonly code?: number } = {}): MockAnswer {
    return this.s.responses.answer(request, { dynamic: false, ...more, ...(seed !== undefined ? { seed } : {}) }, like === undefined ? {} : { like });
  }

  private create(creation: Creation, request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { session, responses, label, method } = this.s;
    const number = session.next(label);
    const seed = (n: number) => (this.s.seed + number + n * 1_000_003) % 4294967296;
    let answer = this.plain(request, like, seed(0));
    if (!isGood(answer)) return answer;
    const query = pairsOf(request.query);
    const made = (a: MockAnswer, value: unknown): Made => ({ request, method, path, answer: a, value, sent: like?.value, query });
    let value = parsed(answer.body);
    let values = valuesFor(creation, made(answer, value));
    if ("lost" in values) return warned(answer, creation.link !== undefined ? `Link "${creation.link.name}" has no value for "${values.lost}", so the mock doesn't remember what ${label} made` : `The answer has no property for "${values.lost}", so the mock doesn't remember what ${label} made. A link in the contract can say where it is`);
    const schema = responses.schemaOf(answer.status);
    // An example is the same each time, but the second order is another one
    for (let i = 1; i <= MOST_TRIES && session.get(keyOf(creation.at, values)) !== undefined; i++) {
      const other = parsed(this.plain(request, like, seed(i), { dynamic: true, code: answer.status }).body);
      const next = pointersOf(creation, value).reduce((v, pointer) => {
        const fresh = at(other, pointer);
        return fresh === undefined ? v : withAt(v, pointer, fresh);
      }, value);
      const tried = valuesFor(creation, made(answer, next));
      if ("lost" in tried || (schema !== undefined && this.s.places.schemas.validateExample(schema, next, "output").length > 0)) continue;
      [value, values] = [next, tried];
    }
    const key = keyOf(creation.at, values);
    if (session.get(key) !== undefined) {
      // The client chose the name itself, or there is only one
      if (responses.has(409)) return responses.error(request, 409, "There is one already", "the session has this resource already");
      answer = warned(answer, "The session had this resource already, and now has the new one");
    }
    const stored = this.resourceOf(answer.status, like?.value, value);
    if (stored === undefined) return answer;
    if (!session.set(key, JSON.stringify(stored))) return full();
    if (value !== undefined) answer = { ...answer, body: `${JSON.stringify(value, null, 2)}\n` };
    return creation.isBelow && headerOf(answer.headers, "location") !== undefined ? this.located(answer, `${request.path.replace(/\/$/, "")}/${encodeURIComponent(values.at(-1) as string)}`) : answer;
  }

  /** Where the new one is, if the contract allows such an address. */
  private located(answer: MockAnswer, address: string): MockAnswer {
    const place = this.s.responses.headerOf(answer.status, "location");
    return place !== undefined && this.s.check.wrongHeader("location", place, address).wrong.length > 0 ? answer : { ...answer, headers: { ...answer.headers, location: address } };
  }

  private use(where: string, request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const { session, responses, method, role } = this.s;
    const values = namesIn(where).map((name) => decoded(path.get(name) ?? ""));
    const key = keyOf(where, values);
    const json = session.get(key);
    if (json === undefined && !(method === "PUT" && role.puts === true)) return responses.error(request, 404, "Not found", "the session has no such resource");
    const before = json === undefined ? undefined : parsed(json);
    if (method === "PUT" || method === "PATCH") return this.change(key, before, values, request, like);
    const answer = this.show(request, like, before, method === "GET");
    if (method === "DELETE" && isGood(answer)) session.delete(key);
    return answer;
  }

  /** What was made: the answer, or if that only says something about it, such as its id, also what was sent. */
  private resourceOf(status: number, sent: unknown, answer: unknown): unknown {
    if (this.isSame(status)) return answer;
    return isObj(sent) && (isObj(answer) || answer === undefined) ? this.described(this.s.role.shown, { ...sent, ...(answer ?? {}) }) : (answer ?? sent);
  }

  private change(key: string, before: unknown, values: readonly string[], request: MockRequest, like: Like | undefined): MockAnswer {
    const { session, method, responses, role } = this.s;
    const sent = like?.value;
    const isNew = before === undefined;
    if (!isNew && (!isObj(sent) || (method === "PATCH" && /json-patch/.test(mediaType(request.headers["content-type"]) ?? "")))) {
      return warned(this.show(request, like, before, false), "The mock can't use this body to change the resource, so it stays as it was", "body");
    }
    if (isNew) {
      const answer = this.plain(request, like, undefined, responses.has(201) ? { code: 201 } : {});
      if (!isGood(answer)) return answer;
      const value = parsed(answer.body);
      const stored = this.resourceOf(answer.status, sent, value);
      return stored !== undefined && !session.set(key, JSON.stringify(stored)) ? full() : answer;
    }
    const known = this.described(role.shown, sent as Readonly<Record<string, unknown>>);
    const next = method === "PATCH" ? mergePatch(before, known) : this.replaced(before, known, values, request);
    const answer = this.show(request, like, next, false);
    if (!isGood(answer)) return answer;
    return session.set(key, JSON.stringify(next)) ? answer : full();
  }

  /** What a PUT leaves out is gone, unless the client can't send it, or the resource needs it. */
  private replaced(before: unknown, sent: Readonly<Record<string, unknown>>, values: readonly string[], request: MockRequest): unknown {
    if (!isObj(before)) return sent;
    const { places, check, role } = this.s;
    const media = check.mediaFor(mediaType(request.headers["content-type"]));
    const schema = media && places.at(media.place, "schema");
    const names = schema && descriptionsOf(places).of(schema).names;
    const shown = this.shownSchema(role.shown);
    const canSend = (key: string) => names?.has(key) === true && !(names.get(key) ?? []).some((p) => flag(places.at(p), "readOnly"));
    let next: Readonly<Record<string, unknown>> = { ...before, ...sent };
    const left = Object.keys(before).filter((key) => !Object.hasOwn(sent, key) && canSend(key) && !values.includes(String(before[key])));
    for (const key of left.slice(0, MOST_LEFT_OUT)) {
      const less = without(next, key);
      const isNeeded = shown !== undefined && places.schemas.validate(shown, less, "output").some((e) => e.keyword === "required");
      if (!isNeeded) next = less;
    }
    return next;
  }

  /** The resource, if that is what the operation answers with. Others say something about it, such as `{ "deleted": true }`. */
  private show(request: MockRequest, like: Like | undefined, value: unknown, isShown: boolean): MockAnswer {
    const { responses } = this.s;
    const usual = this.plain(request, like);
    if (!isShown && !this.isSame(usual.status)) return usual;
    return responses.answer(request, { dynamic: false }, { ...(like !== undefined ? { like } : {}), stored: { value } });
  }

  private shownSchema(operation: Place | undefined): Place | undefined {
    const { places } = this.s;
    const good = operation && places.entries(operation, "responses").find(([status]) => /^2/.test(status))?.[1];
    const media = good && (places.entries(good, "content").find(([type]) => /json/i.test(type))?.[1] ?? good);
    return media && places.at(media, "schema");
  }

  private isSame(status: number): boolean {
    const [a, b] = [this.s.responses.schemaOf(status), this.shownSchema(this.s.role.shown)];
    const own = a && this.s.places.at(a);
    return own !== undefined && b !== undefined && own.value === b.value;
  }

  /** Without what the resource doesn't describe, such as names with typos, which a real service passes over. */
  private described(operation: Place | undefined, sent: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const schema = this.shownSchema(operation);
    if (schema === undefined) return sent;
    const { names, open } = descriptionsOf(this.s.places).of(schema);
    return open || names.size === 0 ? sent : Object.fromEntries(Object.entries(sent).filter(([key]) => names.has(key)));
  }
}

const full = () => problem(507, "The mock can't remember more", "the session has as many resources as the mock remembers; DELETE /__sessions/<name> makes it forget them");
