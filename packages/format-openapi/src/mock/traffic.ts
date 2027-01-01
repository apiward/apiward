/** What a recorded request and its answer break. It reads them as the mock does, so that both mean the same by "valid". */
import { decodePointer, parseJson, placeAt, type ApiGraph, type ApiTraffic, type Compared, type Deviation, type Exchange, type MockIssue, type MockRequest, type PointerSegment, type SchemaError, type TrafficOperation, type TrafficSite } from "@apiward/engine";
import { isJson } from "../rules/util.ts";
import type { Family } from "../types.ts";
import { bestOf, pathsIn, pathsOfServers } from "./index.ts";
import { flag, isObj, ownServers, type Place, Places, pointerText, serversOf, step, text } from "./place.ts";
import { scalar } from "./read.ts";
import { fittingMedia, headerOf, isWrongJson, mediaType, RequestCheck, strings } from "./request.ts";
import { match, template, type Template } from "./route.ts";
import { Usage } from "./usage.ts";

/** Headers that HTTP, browsers and gateways use for every API. Those that say something about the API's own data aren't here, such as Link or Retry-After. */
const USUAL =
  /^(?:accept-ranges|age|allow|alt-svc|cache-control|connection|content-.*|cross-origin-.*|access-control-.*|date|etag|expect-ct|expires|keep-alive|last-modified|nel|origin-agent-cluster|permissions-policy|pragma|proxy-.*|referrer-policy|report-to|reporting-endpoints|sec-.*|server|server-timing|set-cookie|strict-transport-security|te|timing-allow-origin|trailer|transfer-encoding|upgrade|vary|via|www-authenticate|x-cache(?:-.*)?|x-content-type-options|x-dns-prefetch-control|x-download-options|x-envoy-.*|x-frame-options|x-permitted-cross-domain-policies|x-powered-by|x-xss-protection|x-amz-.*|x-amzn-.*|cf-.*)$/;

export function trafficOpenApi(graph: ApiGraph, family: Family): ApiTraffic {
  const places = new Places(graph, family);
  const shared = family === "2.0" ? oldServers(places) : serversOf(places, places.root);
  const serversOfOperation = ownServers(places);
  /** By the servers, each path with its operations there. */
  const groups = new Map<string, { readonly servers: readonly string[]; readonly paths: Map<string, Map<string, Operation>> }>();
  const all: Operation[] = [];
  /** Thousands of operations can share a long list. */
  const keys = new Map<readonly string[], string>();
  const answers = new Map<Place, Answers>();
  for (const { path, items, operations } of pathsIn(places, family)) {
    for (const [method, place] of operations) {
      const servers = family === "2.0" ? shared : serversOfOperation(place, items) ?? shared;
      const key = keys.get(servers) ?? JSON.stringify(servers);
      keys.set(servers, key);
      const described = answers.get(place) ?? answersOf(places, place);
      answers.set(place, described);
      const group = groups.get(key) ?? { servers, paths: new Map<string, Map<string, Operation>>() };
      groups.set(key, group);
      const operation = new Operation(method, path, places, family, items, place, described);
      all.push(operation);
      group.paths.set(path, (group.paths.get(path) ?? new Map<string, Operation>()).set(method, operation));
    }
  }
  return {
    operations: all,
    sites: [...groups.values()].map(({ servers, paths }) => siteOf(places, servers, [...paths].map(([path, operations]) => template(path, operations)))),
    usage: () => new Usage(places, family, all),
    paths: { uri: places.root.uri, pointer: ["paths"] },
    ...(places.left > 0 ? { incomplete: true as const } : {}),
    problems: places.lost().map(({ uri, message }) => ({ uri, message: message.replace("the mock doesn't have what it stands for", "what it stands for isn't compared").replace("the mock doesn't check it", "it isn't checked") })),
  };
}

function oldServers(places: Places): string[] {
  const [host, base] = [text(places.root, "host") ?? "", text(places.root, "basePath") ?? ""];
  return host === "" ? [base] : (strings(places.root, "schemes") ?? ["https"]).map((s) => `${s}://${host}${base}`);
}

function siteOf(places: Places, servers: readonly string[], paths: readonly Template<Map<string, Operation>>[]): TrafficSite {
  return {
    bases: pathsOfServers(servers),
    origins: [...new Set(servers.flatMap((s) => originOf(s) ?? []))],
    names: ({ method }, path) => match(paths, path).some((f) => f.values.size === 0 && f.target.has(method)),
    compare(exchange, path) {
      const found = match(paths, path);
      for (const method of exchange.method === "HEAD" ? ["HEAD", "GET"] : [exchange.method]) {
        const hit = found.find((f) => f.target.has(method));
        const operation = hit?.target.get(method);
        if (hit === undefined || operation === undefined) continue;
        const request: MockRequest = { path, query: exchange.query, headers: exchange.headers, body: exchange.body ?? "" };
        const clean = (p: string) => p.split(/[?#]/, 1)[0];
        const same = found.flatMap((f) => { const o = f.target.get(method); return o !== undefined && clean(o.path) === clean(operation.path) ? [o] : []; });
        const result = (same.length === 1 ? operation : bestOf(same, request, hit.values, places.schemas)).compare(exchange, request, hit.values);
        // The answer to a HEAD has no body, so nobody knows whether that of GET is right
        const { answer: _notSeen, ...rest } = result;
        return method === exchange.method ? result : rest;
      }
      const [first] = found.flatMap((f) => [...f.target.values()]);
      return first === undefined ? {} : { path: first.path };
    },
  };
}

/** In small letters, without the usual port. */
export function originOf(url: string): string | undefined {
  const [, scheme = "", host = ""] = /^(https?):\/\/([^/?#@\s]+)/i.exec(url) ?? [];
  if (host === "") return undefined;
  const usual = scheme.toLowerCase() === "https" ? ":443" : ":80";
  const name = host.toLowerCase();
  return `${scheme.toLowerCase()}://${name.endsWith(usual) ? name.slice(0, -usual.length) : name}`;
}

interface Answers {
  readonly answers: TrafficOperation["answers"];
  readonly all: ReadonlyMap<string, Place>;
  readonly lost: ReadonlySet<string>;
}

function answersOf(places: Places, place: Place): Answers {
  const all = new Map(places.entries(place, "responses").map(([k, v]) => [/^default$/i.test(k) ? "default" : k.toUpperCase(), v]));
  // Where the operation names them, and not where shared ones are
  const own = step(place, "responses") ?? place;
  const listed = places.at(place, "responses")?.value;
  // A reference that leads nowhere still says that there is such an answer
  const lost = new Set((isObj(listed) ? Object.keys(listed) : []).map((k) => (/^default$/i.test(k) ? "default" : k.toUpperCase())).filter((k) => !all.has(k)));
  const answers = [...all.keys(), ...lost].filter((k) => /^(?:[1-5](?:\d\d|XX)|default)$/.test(k)).map((name) => ({ name, place: { uri: own.uri, pointer: [...own.pointer, name] } }));
  return { answers, all, lost };
}

class Operation implements TrafficOperation {
  readonly label: string;
  readonly path: string;
  readonly place: Place;
  readonly answers: TrafficOperation["answers"];
  private readonly places: Places;
  private readonly family: Family;
  readonly items: readonly Place[];
  /** The answers, by their names in capitals. */
  readonly all: ReadonlyMap<string, Place>;
  private readonly lost: ReadonlySet<string>;
  private made: RequestCheck | undefined;

  constructor(method: string, path: string, places: Places, family: Family, items: readonly Place[], place: Place, { answers, all, lost }: Answers) {
    this.label = `${method} ${path}`;
    this.path = path;
    this.places = places;
    this.family = family;
    this.items = items;
    this.place = place;
    this.all = all;
    this.lost = lost;
    this.answers = answers;
  }

  get check(): RequestCheck {
    return (this.made ??= new RequestCheck(this.places, this.family, this.items, this.place));
  }

  compare(exchange: Exchange, request: MockRequest, path: ReadonlyMap<string, string>): Compared {
    const deviations: Deviation[] = [];
    const unchecked: string[] = [];
    const { status } = exchange;
    const excused: MockIssue[] = [];
    const wrong = this.places.schemas.together(() => this.wrongIn(exchange, request, path, unchecked, excused));
    // An error can be for a mistake that isn't reported
    const isClean = wrong.length === 0 && unchecked.length === 0 && (status < 400 || excused.length === 0);
    const names = isClean ? this.namesIn(status, request) : undefined;
    const base = { operations: [this], values: path, ...(names !== undefined ? { names } : {}) };
    if (status >= 200 && status < 300) for (const i of wrong) deviations.push({ rule: "wrong-request-refused", place: this.place, message: `${this.label} accepts a wrong request: ${steady(i.message)}`, detail: `; it answered ${status}` });
    const name = [String(status), `${Math.floor(status / 100)}XX`, "default"].find((k) => this.all.has(k) || this.lost.has(k));
    // 304 is an answer to what the client asked of HTTP, and not of this API
    if (status === 304 && name !== "304") return { ...base, refused: false, deviations, unchecked };
    if (name === undefined) {
      const has = [...this.all.keys()].slice(0, 20).join(", ");
      deviations.push({ rule: "status-documented", place: step(this.place, "responses") ?? this.place, message: `${this.label} answered ${status}, which the contract doesn't have`, detail: has === "" ? "" : `; it has ${has}` });
    } else if (this.lost.has(name)) unchecked.push("answers whose description is a reference that leads nowhere");
    else this.places.schemas.together(() => this.answer(exchange, this.all.get(name) as Place, deviations, unchecked));
    return { ...base, ...(name !== undefined ? { answer: name } : {}), refused: wrong.length > 0 && status >= 400 && status < 500, deviations, unchecked };
  }

  /** What an answer shows about names that the contract doesn't have. An error shows it only if they are all in one place. */
  private namesIn(status: number, request: MockRequest): Compared["names"] {
    const accepted = status >= 200 && status < 300;
    if (!accepted && status !== 400 && status !== 422) return undefined;
    const found = new Set(this.check.unknown(request, this.path).map((i) => i.in));
    // Where the query has no names, such as at /health, there is none to misspell
    const hasNames = this.check.parameters.some((p) => p.in === "query" || p.in === "querystring");
    const unknown = (["query", "body"] as const).filter((where) => found.has(where) && (where === "body" || !accepted || hasNames));
    return accepted || found.size < 2 ? { unknown, accepted } : undefined;
  }

  private wrongIn(exchange: Exchange, request: MockRequest, path: ReadonlyMap<string, string>, unchecked: string[], excused: MockIssue[]): readonly MockIssue[] {
    const type = mediaType(request.headers["content-type"]);
    const media = this.check.body?.media ?? [];
    const takesForm = this.check.parameters.some((p) => p.in === "formData");
    const readable = type === undefined || type === "application/x-www-form-urlencoded" || (!takesForm && (isJson(type) || type === "text/plain"));
    if (media.length > 0 || takesForm) {
      if (exchange.body === undefined) unchecked.push("request bodies that the recording leaves out");
      else if (request.body !== "" && !readable) unchecked.push(`request bodies in ${type}`);
    }
    const found = this.check.all(exchange.body === undefined ? { ...request, body: "" } : request, path, (i) => {
      const { body } = exchange;
      const counts =
        // Browsers leave cookies out when they export what they recorded
        !(i.in === "cookie" && request.headers["cookie"] === undefined) &&
        !((i.in === "formData" || i.in === "body") && body === undefined) &&
        // A server may ignore it
        !i.message.endsWith(": is read-only and must not be sent in requests") &&
        // Swagger 2.0 can leave out what an operation takes
        !(i.ruleId === "mock/body-type" && this.undeclared("consumes"));
      if (!counts) excused.push(i);
      return counts;
    });
    if (found.unchecked.length > 0) unchecked.push("requests whose schema takes too long to check");
    const chosen = this.check.mediaFor(type);
    const schema = chosen && step(chosen.place, "schema");
    return found.issues
      .map((i) => {
        const parameter = i.in === "body" ? undefined : this.check.parameters.find((p) => p.in === i.in && p.name === i.name)?.place;
        const from = i.in === "body" ? schema : parameter && (this.family === "2.0" ? parameter : step(parameter, "schema"));
        return i.pointer === undefined ? i : { ...i, message: i.message.replace(` at ${i.pointer}`, () => this.steadyPath(from, decodePointer(i.pointer as string) ?? [], i.message)) };
      });
  }

  /** Whether a Swagger 2.0 description says nothing about media types. */
  private undeclared(key: "consumes" | "produces"): boolean {
    return this.family === "2.0" && (strings(this.place, key) ?? strings(this.places.root, key)) === undefined;
  }

  /** Such as ` at /items/x/id`, with a star for `x`: items of a list, and names that the schema doesn't have. Those can be IDs, and differ each time. */
  private steadyPath(schema: Place | undefined, path: readonly PointerSegment[], message: string): string {
    const { schemas } = this.places;
    let here: Place | undefined = schema;
    const out: string[] = [];
    // The message names the property itself. It can be long, and is no text for a pattern
    for (const key of message.endsWith('" is not allowed') && message.includes('property "') ? path.slice(0, -1) : path) {
      const shape: ReturnType<Places["schemas"]["shape"]> | undefined = here && schemas.shape(here);
      const own = shape?.properties.get(String(key));
      out.push(own !== undefined ? pointerText([key]) : "/*");
      if (own !== undefined) here = own;
      else if (shape?.items !== undefined && /^\d+$/.test(String(key))) here = shape.items;
      else {
        const map: Place | undefined = here && this.places.at(here);
        here = map && (step(map, "additionalProperties") ?? this.places.entries(map, "patternProperties")[0]?.[1]);
      }
    }
    return out.length === 0 ? "" : ` at ${out.join("")}`;
  }

  private answer(exchange: Exchange, response: Place, out: Deviation[], unchecked: string[]): void {
    const { status, answerHeaders: headers, answerBody: body } = exchange;
    const what = `The ${status} of ${this.label}`;
    this.headers(headers, response, what, out, unchecked);
    if (exchange.method === "HEAD" || status === 204 || status === 304) return;
    const media = this.media(response);
    if (body === undefined) return void unchecked.push("bodies that the recording leaves out");
    const type = mediaType(headerOf(headers, "content-type"));
    if (media.length === 0) {
      if (body !== "" && status >= 200 && (status < 300 || status >= 400)) out.push({ rule: "media-type-documented", place: response, message: `${what} has a body${type === undefined ? "" : ` (${type})`}, and the contract has none` });
      return;
    }
    if (body === "") {
      if (media.some((m) => step(m.place, "schema") !== undefined && isJson(mediaType(m.type) ?? ""))) out.push({ rule: "body-valid", place: response, message: `${what} has no body, and the contract has one` });
      return;
    }
    const likely = type === undefined ? (media.length === 1 ? media : []) : fittingMedia(media, headers["content-type"] ?? "", type);
    if (likely.length === 0) {
      const has = media.map((m) => m.type).slice(0, 10).join(", ");
      return void out.push({ rule: "media-type-documented", place: response, message: type === undefined ? `${what} doesn't say its media type` : `${what} is ${type}, which the contract doesn't have`, detail: `; it has ${has}` });
    }
    // Several can differ only in a parameter that the answer leaves out: it is right if it fits one of them
    const tries = likely.map((m) => {
      const [wrong, open]: [Deviation[], string[]] = [[], []];
      this.body(body, type ?? mediaType(m.type) ?? "", m.place, what, response, wrong, open);
      return { wrong, open };
    });
    const best = tries.find((t) => t.wrong.length === 0) ?? tries[0];
    out.push(...(best?.wrong ?? []));
    unchecked.push(...(best?.open ?? []));
  }

  private body(body: string, type: string, media: Place, what: string, response: Place, out: Deviation[], unchecked: string[]): void {
    const schema = step(media, "schema");
    const item = this.family === "3.2" ? step(media, "itemSchema") : undefined;
    const { schemas } = this.places;
    const read = (at: Place, sent: string) => {
      const { doc, diagnostics } = parseJson(sent, "answer:body");
      if (doc === undefined || diagnostics.some(isWrongJson)) out.push({ rule: "body-valid", place: response, message: `${what} is not valid JSON` });
      else this.breaks(at, schemas.validateNode(at, doc.root, "output"), what, response, out, unchecked);
    };
    if (schema !== undefined && isJson(type)) read(schema, body);
    else if (item !== undefined && /(?:jsonl|ndjson|json-lines)$/.test(type)) for (const l of body.split("\n")) l.trim() === "" || read(item, l);
    else if (schema !== undefined && type === "text/plain") this.breaks(schema, scalar(schemas, schema, body).errors, what, response, out, unchecked);
    else if (schema !== undefined || item !== undefined) unchecked.push(`bodies in ${type}`);
  }

  private breaks(schema: Place, errors: readonly SchemaError[], what: string, response: Place, out: Deviation[], unchecked: string[]): void {
    for (const e of errors) {
      if (e.unchecked === true) unchecked.push("bodies whose schema takes too long to check");
      else if (e.keyword === "$ref") unchecked.push("bodies whose schema has a reference that leads nowhere");
      else out.push({ rule: "body-valid", place: placeAt(e.schemaPointer) ?? response, message: `${what} breaks its schema${this.steadyPath(schema, e.instancePointer, e.message)}: ${steady(e.message)}` });
    }
  }

  private headers(sent: Exchange["answerHeaders"], response: Place, what: string, out: Deviation[], unchecked: string[]): void {
    const described = new Map(this.places.entries(response, "headers").map(([name, place]) => [name.toLowerCase(), { name, place }]));
    for (const [key, { name, place }] of described) {
      if (key === "content-type") continue;
      const value = headerOf(sent, key);
      if (value === undefined && key === "set-cookie") {
        // Browsers leave it out when they export what they recorded
        if (flag(place, "required")) unchecked.push("required Set-Cookie headers, which recordings can leave out");
      } else if (value === undefined) {
        if (flag(place, "required")) out.push({ rule: "header-valid", place, message: `${what} has no header "${name}", and the contract requires it` });
      } else {
        const read = this.check.wrongHeader(name, place, value);
        const schema = this.family === "2.0" ? place : step(place, "schema");
        for (const e of read.wrong) out.push({ rule: "header-valid", place, message: `${what}: header "${name}"${this.steadyPath(schema, e.instancePointer, e.message)}: ${steady(e.message)}` });
        if (read.unchecked) unchecked.push("headers that are written in a way that isn't read");
      }
    }
    for (const name of Object.keys(sent)) {
      if (described.has(name) || USUAL.test(name) || sent[name] === undefined) continue;
      out.push({ rule: "header-documented", place: { uri: this.places.root.uri, pointer: ["paths"] }, message: `Answers have the header "${name}", which the contract doesn't have there`, detail: `, such as the ${exchangeOf(what)}` });
    }
  }

  media(response: Place): { readonly type: string; readonly place: Place }[] {
    if (this.family !== "2.0") return this.places.entries(response, "content").map(([type, place]) => ({ type, place }));
    if (step(response, "schema") === undefined) return [];
    // Without `produces`, the contract says nothing about the media type
    const examples = this.places.entries(response, "examples").map(([type]) => type).filter((t) => t.includes("/"));
    return (this.undeclared("produces") ? ["*/*"] : [...(strings(this.place, "produces") ?? strings(this.places.root, "produces") ?? []), ...examples]).map((type) => ({ type, place: response }));
  }
}

const exchangeOf = (what: string) => what.replace(/^The /, "");

/** Without what differs from one request to the next. */
const steady = (message: string) =>
  message
    .replace(/ \((?:got|found) -?[\d.][^)]{0,40}\)/, "")
    .replace(/^property name "[^]*?" (?=must|is|has|can)/, "a property name ")
    .replace(/items at index \d+ and \d+/, "items")
    .replace(/item at index \d+/, "an item")
    .replace(/\/\d+(?=[/:])/g, "/*");
