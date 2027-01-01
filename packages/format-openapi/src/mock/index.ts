/** Answers requests as an OpenAPI description says (ADR 0008). */
import { byText, ApiTooLarge, Effort, type Like, type MockIssue, type Schemas, type ApiGraph, type ApiMock, type MockAnswer, type MockForm, type MockListing, type MockOperation, type MockOptions, type MockRequest } from "@apiward/engine";
import type { Family } from "../types.ts";
import { HTTP_METHODS } from "../types.ts";
import { FormOf } from "./form.ts";
import { isDeep } from "./json.ts";
import { isObj, Places, serverUrl, step, text, type Place } from "./place.ts";
import { PREFERENCES, RequestCheck, type Found, WITH_SESSION } from "./request.ts";
import { problem, Responses, wantedBy } from "./response.ts";
import { decoded, match, template } from "./route.ts";
import { listed } from "./listed.ts";
import { Memory, type Situation } from "./memory.ts";
import { rolesOf, type Role, type Stateful } from "./state.ts";
import { missingCredentials, unknownIn } from "./security.ts";

export function mockOpenApi(graph: ApiGraph, family: Family, options: MockOptions): ApiMock {
  const places = new Places(graph, family);
  const found = fewPathsIn(places, family);
  const unknown = unknownIn(places, found);
  const paths = found.flatMap(({ path, items, operations: own }) => {
    const operations = new Map<string, Operation>();
    for (const [method, place] of own) {
      operations.set(method, new Operation(method, path, places, family, items, place, options));
    }
    return operations.size === 0 ? [] : [template(path, operations)];
  });
  const all = paths.flatMap((p) => [...p.target.values()]);
  const roles = options.sessions === undefined ? undefined : rolesOf(all, places);
  for (const [operation, role] of roles ?? []) (operation as Operation).role = role;
  return {
    operations: all,
    ...(roles !== undefined ? { remembers: remembered(roles) } : {}),
    bases: basesOf(places, family),
    problems: [...places.lost(), ...unknown.map((name) => ({ uri: places.root.uri, message: `there is no security scheme ${JSON.stringify(name)}, so the mock doesn't ask for it` }))],
    find(method, path, meant) {
      const found = match(paths, path);
      if (found.length === 0) return undefined;
      for (const m of method === "HEAD" ? ["HEAD", "GET"] : [method]) {
        const hit = found.find((f) => f.target.has(m));
        const operation = hit?.target.get(m);
        if (hit === undefined || operation === undefined) continue;
        // Paths of AWS differ only after a "#": the request that fits tells which one it is
        const same = found.flatMap((f) => (withoutMark(f.target.get(m)?.path) === withoutMark(operation.path) ? (f.target.get(m) ?? []) : []));
        const chosen = same.find((o) => o === meant);
        const answer: MockOperation["answer"] = (request) => (chosen ?? (same.length === 1 ? operation : bestOf(same, request, hit.values, places.schemas))).answer(request, hit.values);
        return { label: operation.label, answer } satisfies MockOperation;
      }
      const allow = new Set(found.flatMap((f) => [...f.target.keys()]));
      if (allow.has("GET")) allow.add("HEAD");
      return { allow: [...allow].sort(byText) };
    },
  };
}

function remembered(roles: ReadonlyMap<Stateful, Role>): NonNullable<ApiMock["remembers"]> {
  const lists = new Map([...roles].flatMap(([o, r]) => (r.lists !== undefined && o.method === "GET" ? [[r.lists.of, `GET ${o.path}`] as const] : [])));
  return [...roles].flatMap(([o, { creates, at, puts }]) => {
    const path = creates?.at ?? (puts === true ? at : undefined);
    if (path === undefined) return [];
    const list = lists.get(path);
    return [{ by: `${o.method} ${o.path}`, at: path, ...(creates?.link !== undefined ? { link: creates.link.name } : {}), ...(list !== undefined ? { lists: list } : {}) }];
  });
}

interface Checked {
  readonly check: RequestCheck;
}

/** Of larger or deeper bodies, an answer takes nothing over. With its indentation, it would be many times as large. */
const LONGEST_LIKE = 100_000;
const MOST_ISSUES = 20;

/** For the form of one operation. */
const FORM_STEPS = 5_000_000;

/** For requests that name none. */
const DEFAULT_SESSION = "default";

/** Bodies can be large, so only a few operations look at them. */
const MOST_BODIES = 10;
/** To choose an operation, before the request is checked. Each gets a part, so that a slow one leaves enough for the others. */
const CHOICE_STEPS = 20_000_000;

export function bestOf<O extends Checked>(operations: readonly O[], request: MockRequest, path: ReadonlyMap<string, string>, schemas: Schemas): O {
  const steps = new Effort(CHOICE_STEPS);
  const within = (check: () => Found) => steps.part(CHOICE_STEPS / MOST_BODIES, (effort) => schemas.together(check, effort));
  const likely = fitting(operations, (o) => within(() => o.check.inParameters(request, path)));
  const [first = operations[0] as O] = likely;
  if (likely.length < 2 || request.body === "") return first;
  return fitting(likely.slice(0, MOST_BODIES), (o) => within(() => o.check.all(request, path)))[0] ?? first;
}

/** Without those that the request is wrong for. Those that can't be checked completely come last. */
function fitting<O>(operations: readonly O[], check: (o: O) => Found): O[] {
  const [sure, unsure]: [O[], O[]] = [[], []];
  for (const o of operations) {
    const { issues, unchecked } = check(o);
    if (issues.length === 0) (unchecked.length === 0 ? sure : unsure).push(o);
  }
  return [...sure, ...unsure];
}

const withoutMark = (path: string | undefined) => path?.split(/[?#]/, 1)[0];

export interface PathItem {
  /** The path item, and what its `$ref` leads to if there is more next to it. The first one that says something counts. */
  readonly items: readonly Place[];
  readonly operations: readonly (readonly [string, Place])[];
}

/** The operations that can be called. The documentation has them in the same order. */
export function pathsIn(places: Places, family: Family, key: "paths" | "webhooks" = "paths"): (PathItem & { readonly path: string })[] {
  const map = places.at(places.root, key);
  if (!isObj(map?.value)) return [];
  const known = new Map<Place, PathItem>();
  return Object.keys(map.value).flatMap((path) => {
    const item = (key === "paths" ? path.startsWith("/") : true) ? step(map, path) : undefined;
    const found = item === undefined ? undefined : pathItemAt(places, item, family, known);
    return found === undefined ? [] : [{ path, ...found }];
  });
}

/** Far more than any real API has. Paths can share operations, so a short file can have endlessly many. */
export const MOST_OPERATIONS = 1_000_000;

/** The same, for those who keep something about each operation. */
export function fewPathsIn(places: Places, family: Family, key: "paths" | "webhooks" = "paths"): ReturnType<typeof pathsIn> {
  const found = pathsIn(places, family, key);
  const count = found.reduce((n, p) => n + p.operations.length, 0);
  if (count > MOST_OPERATIONS) throw new ApiTooLarge(tooMany(count));
  return found;
}

export const tooMany = (count: number) => `the API has ${count.toLocaleString("en-US")} operations, and at most ${MOST_OPERATIONS.toLocaleString("en-US")} are possible here`;

const MOST_STEPS = 32;

/** `known` has what references lead to: thousands of paths can share it. */
export function pathItemAt(places: Places, item: Place, family: Family, known: Map<Place, PathItem>): PathItem | undefined {
  const next = nextOf(places, item);
  if (next === undefined) return hasRef(item) ? partOf(places, item, family) : { items: [item], operations: [...new Map(operationsIn(places, item, family))] };
  let behind = known.get(next);
  if (behind === undefined) {
    const parts: Place[] = [];
    for (let part: Place | undefined = next; part !== undefined && parts.length < MOST_STEPS && !parts.includes(part); part = nextOf(places, part)) parts.push(part);
    behind = parts.reduceRight<PathItem>((rest, part) => joined(partOf(places, part, family), rest), { items: [], operations: [] });
    known.set(next, behind);
  }
  return joined(partOf(places, item, family), behind);
}

const hasRef = (item: Place) => isObj(item.value) && typeof item.value["$ref"] === "string";
const nextOf = (places: Places, item: Place): Place | undefined => (hasRef(item) ? places.resolve(item.uri, text(item, "$ref") as string, item.pointer) : undefined);

/** What one of several says. Undefined if there is only a reference, or extensions next to it. */
function partOf(places: Places, item: Place, family: Family): PathItem | undefined {
  if (hasRef(item) && Object.keys(item.value as object).every((key) => key === "$ref" || key.startsWith("x-"))) return undefined;
  return { items: [item], operations: [...new Map(operationsIn(places, item, family))] };
}

function joined(first: PathItem | undefined, rest: PathItem): PathItem {
  if (first === undefined) return rest;
  if (rest.items.length === 0) return first;
  const items = [...first.items, ...rest.items];
  // With another part there, an empty operation says nothing
  const [own, behind] = [first, rest].map(({ operations }) => (operations.every(([, place]) => isObj(place.value)) ? operations : operations.filter(([, place]) => isObj(place.value)))) as [PathItem["operations"], PathItem["operations"]];
  if (own.length === 0 || behind.length === 0) return { items, operations: own.length === 0 ? behind : own };
  const all = new Map([...behind, ...own]);
  const usual = [...HTTP_METHODS, "query"].flatMap((m) => {
    const place = all.get(m.toUpperCase());
    return place === undefined ? [] : [[m.toUpperCase(), place] as const];
  });
  return { items, operations: [...new Map([...usual, ...all])] };
}

export function operationsIn(places: Places, item: Place, family: Family): (readonly [string, Place])[] {
  const methods = family === "3.2" ? [...HTTP_METHODS, "query"] : HTTP_METHODS;
  const more = family === "3.2" ? places.entries(item, "additionalOperations").filter(([method]) => /^[\w!#$%&'*+.^`|~-]+$/.test(method)) : [];
  return [...methods.flatMap((m) => {
    const place = step(item, m);
    return place === undefined ? [] : [[m.toUpperCase(), place] as const];
  }), ...more];
}

/** The paths of the servers. Those of single paths and operations don't count. */
function basesOf(places: Places, family: Family): string[] {
  return pathsOfServers(family === "2.0" ? [text(places.root, "basePath") ?? ""] : places.list(places.root, "servers").map((server) => serverUrl(places, server)));
}

export function pathsOfServers(urls: readonly string[]): string[] {
  const bases = urls.map((url) => {
    const start = /^[a-z][a-z\d+.-]{0,30}:\/\//i.exec(url)?.[0].length ?? (url.startsWith("//") ? 2 : 0);
    const rest = url.slice(start).split(/[?#]/, 1)[0] as string;
    const path = start === 0 ? rest : rest.includes("/") ? rest.slice(rest.indexOf("/")) : "";
    const parts = path.split("/").filter((p) => p !== "" && p !== "." && p !== "..");
    return parts.map((p) => `/${p}`).join("");
  });
  return bases.length === 0 ? [""] : [...new Set(bases)];
}

interface Parts {
  readonly check: RequestCheck;
  readonly responses: Responses;
  readonly form: FormOf;
}

class Operation implements MockListing {
  readonly label: string;
  readonly id?: string;
  readonly method: string;
  readonly path: string;
  readonly about?: string;
  /** What it does with what a session remembers. */
  role: Role | undefined;
  readonly place: Place;
  private readonly places: Places;
  private readonly options: MockOptions;
  private readonly reserved: readonly string[];
  private readonly make: () => Parts;
  private made: Parts | undefined;
  private filled: MockForm | undefined;

  constructor(method: string, path: string, places: Places, family: Family, items: readonly Place[], place: Place, options: MockOptions) {
    this.method = method;
    this.path = path;
    this.label = `${method} ${path}`;
    const id = text(place, "operationId");
    if (id !== undefined) this.id = id;
    const about = text(place, "summary");
    if (about !== undefined) this.about = about;
    this.places = places;
    this.place = place;
    this.options = options;
    this.reserved = options.sessions === undefined ? PREFERENCES : WITH_SESSION;
    // When it is first used: an API can have thousands of operations
    this.make = () => {
      const check = new RequestCheck(places, family, items, place, this.reserved);
      return { check, responses: new Responses(places, family, place, options.seed), form: new FormOf(places, family, path, place, check, options.seed) };
    };
  }

  private get parts(): Parts {
    return (this.made ??= this.make());
  }

  get check(): RequestCheck {
    return this.parts.check;
  }

  /** Kept, as all forms share a limit: a collection has that of each operation. */
  form(): MockForm {
    return (this.filled ??= this.places.forms.part(FORM_STEPS, (steps) => this.places.schemas.together(() => this.parts.form.form(this.parts.responses.choices()), steps)));
  }

  request(fields: Parameters<MockListing["request"]>[0], body: Parameters<MockListing["request"]>[1], withPath?: boolean): MockRequest {
    return this.parts.form.request(fields, body, withPath);
  }

  /** What the answer takes over from a request: who orders 7 lamps gets an order of 7 lamps. */
  private likeOf(request: MockRequest, path: ReadonlyMap<string, string>): Like | undefined {
    const { check } = this.parts;
    const members = new Map<string, readonly unknown[]>();
    for (const [name, sent] of path) {
      const parameter = check.parameters.find((p) => p.in === "path" && p.name === name);
      const plain = decoded(sent);
      // The answer can have a number where the path has text
      members.set(name, [...(parameter === undefined ? [] : [check.valueOf(parameter, sent)]), plain, ...(/^-?(?:0|[1-9]\d{0,14})$/.test(plain) ? [Number(plain)] : [])]);
    }
    // `?status=OPEN,DONE` lists orders with one or the other
    const items = new Map([...check.queryOf(request.query)].map(([name, value]) => [name, Array.isArray(value) ? value.slice(0, 1) : [value]]));
    const value = request.body.length > LONGEST_LIKE ? undefined : check.bodyOf(request);
    if (members.size === 0 && items.size === 0 && value === undefined) return undefined;
    return { members, items, ...(value !== undefined && !isDeep(value) ? { value } : {}) };
  }

  private remembered(situation: Situation, request: MockRequest, path: ReadonlyMap<string, string>, like: Like | undefined): MockAnswer {
    const memory = new Memory(situation);
    return situation.role.lists === undefined ? memory.answer(request, path, like) : listed(situation, situation.role.lists, memory.valuesOf(path), request, like);
  }

  answer(request: MockRequest, path: ReadonlyMap<string, string>): MockAnswer {
    const { check, responses } = this.parts;
    const wanted = wantedBy(request, this.reserved);
    if ("status" in wanted) return wanted;
    const { schemas } = this.places;
    let unchecked: readonly string[] = [];
    let warnings: readonly MockIssue[] = [];
    let like: Like | undefined;
    // Who asks for an error gets it, whatever the request is like
    if (wanted.code === undefined || wanted.code < 400) {
      const missing = missingCredentials(this.places, this.place, request);
      if (missing !== undefined) {
        const status = !responses.has(401) && responses.has(403) ? 403 : 401;
        const headers: Record<string, string> = missing.challenge !== undefined && status === 401 ? { "www-authenticate": missing.challenge } : {};
        const reason = `the request has no credentials: ${missing.names.join(" and ")}`;
        const own = responses.has(status) ? schemas.together(() => responses.answer(request, { code: status, dynamic: false }, { anyType: true })) : undefined;
        if (own?.status !== status) return problem(status, "Credentials are missing", reason, { headers });
        return { ...own, headers: { ...headers, ...own.headers }, reason };
      }
      const found = schemas.together(() => check.all(request, path));
      let { issues } = found;
      ({ unchecked } = found);
      const wrong = new Set(issues.map((i) => i.in === "body" ? i.pointer : undefined));
      warnings = check.unknown(request, this.path).filter((w) => w.pointer === undefined || !wrong.has(w.pointer));
      if (this.options.strict === true) [issues, warnings] = [[...issues, ...warnings.map((w) => ({ ...w, severity: "error" as const }))].slice(0, MOST_ISSUES), []];
      if (issues.length > 0) {
        const { invalidStatus } = this.options;
        const title = "The request breaks the contract";
        const reason = `${issues.length} problem${issues.length === 1 ? "" : "s"} in the request for ${this.label}`;
        const own = schemas.together(() => responses.refuse(request, wanted, invalidStatus, { issues, title }));
        const refused = own === undefined ? problem(invalidStatus, title, reason, { issues }) : { ...own, reason, issues };
        const all = [...unchecked, ...(own?.unchecked ?? [])];
        return { ...refused, ...(warnings.length > 0 ? { warnings } : {}), ...(all.length > 0 ? { unchecked: all } : {}) };
      }
      like = schemas.together(() => this.likeOf(request, path));
    }
    // An invalid one was refused above, as a real service does before it does anything
    // Any POST can have a key that makes it safe to repeat
    const role = this.role ?? (this.method === "POST" ? {} : undefined);
    // Who asks for a certain answer gets it, and nothing is remembered
    const session = role === undefined || wanted.code !== undefined || wanted.example !== undefined ? undefined : this.options.sessions?.(wanted.session ?? DEFAULT_SESSION);
    const made: MockAnswer = schemas.together(() => (role === undefined || session === undefined ? responses.answer(request, wanted, like === undefined ? {} : { like }) : this.remembered({ places: this.places, check, responses, role, session, wanted: { ...wanted, seed: wanted.seed ?? this.options.seed }, method: this.method, path: this.path, label: this.label }, request, path, like)));
    if (made.warnings !== undefined) warnings = [...warnings, ...made.warnings];
    const all = [...unchecked, ...(made.unchecked ?? [])];
    const answer = { ...made, ...(warnings.length > 0 ? { warnings } : {}), ...(all.length > 0 ? { unchecked: all } : {}) };
    // Nor is an explanation of the mock itself dropped: something has to be corrected first
    if (answer.reason !== undefined || answer.issues !== undefined) return answer;
    const asked = wanted.code !== undefined && wanted.code >= 400; // that wasn't checked
    return wanted.noAnswer === true || (!asked && this.options.drops?.(this) === true) ? { ...answer, dropped: true } : answer;
  }
}
