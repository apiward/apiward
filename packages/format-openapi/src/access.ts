/** The credentials that each operation asks for. OpenAPI has them for the whole API, and an operation can have its own instead. */
import { byText, fingerprint, type AccessOperation, type AccessRequirement, type AccessScheme, type AccessVisitor, type AccessWay, type ApiAccess, type ApiGraph } from "@apiward/engine";
import { operationsIn } from "./mock/index.ts";
import { isObj, Places, text, type Place } from "./mock/place.ts";
import { schemeOf } from "./mock/security.ts";
import type { Family } from "./types.ts";

/** Far more than any real API has. Paths can share operations, so a short file can have endlessly many. */
const MOST_OPERATIONS = 50_000;
const MOST_NAMES = 2_000_000;
const MOST_BESIDE = 20;
const MOST_METHOD = 50;

export function accessOf(graph: ApiGraph, family: Family, visitor?: AccessVisitor): ApiAccess {
  const places = new Places(graph, family);
  const schemes = new Map<string, AccessScheme | null>();
  const requirements: AccessRequirement[] = [];
  const problems = new Set<string>();
  const unlisted = (problem: string, path?: string, besides?: readonly string[]) => {
    if (problems.has(problem)) return;
    problems.add(problem);
    visitor?.unlisted(problem, path, besides);
  };
  /** Scopes and schemes that were read. With YAML aliases, a short file can have endlessly many. */
  let names = 0;
  let isUnsure = false;
  const wrong = (what: string) => {
    isUnsure = true;
    problems.add(`${what}, so the list can be wrong; apiward check says where`);
  };
  /** Requirements that couldn't be read completely. */
  const unsure = new Set<number>();

  /** Since OpenAPI 3.2, an address can stand for the name. */
  const nameOf = (scheme: string): string => {
    // The scheme with this name can be a reference itself
    const [, direct] = /^#\/components\/securitySchemes\/([^/%]+)$/.exec(scheme) ?? [];
    if (direct !== undefined && schemeOf(places, scheme) !== undefined) return direct.replaceAll("~1", "/").replaceAll("~0", "~");
    const [first, second, name, ...more] = scheme.includes("/") ? (schemeOf(places, scheme)?.pointer ?? []) : [];
    return first === "components" && second === "securitySchemes" && name !== undefined && more.length === 0 && schemeOf(places, String(name))?.value === schemeOf(places, scheme)?.value ? String(name) : scheme;
  };
  const wayOf = (way: object): AccessWay =>
    Object.entries(way).map(([written, scopes]) => {
      const scheme = nameOf(written);
      if (!schemes.has(scheme)) schemes.set(scheme, aboutScheme(schemeOf(places, scheme)));
      const texts = Array.isArray(scopes) ? scopes.filter((s) => typeof s === "string") : [];
      if (schemes.get(scheme) === null) isUnsure = true;
      names += 1 + texts.length;
      if (!Array.isArray(scopes) || texts.length < scopes.length) wrong("the scopes of a security scheme aren't a list of texts");
      return { scheme, scopes: texts };
    });
  const read = (security: unknown): AccessRequirement => {
    if (security === undefined) return { access: "unsaid", ways: [] };
    if (!Array.isArray(security)) {
      wrong("a security isn't a list");
      return { access: "unsaid", ways: [] };
    }
    const either = security.filter(isObj);
    if (either.length < security.length) wrong("a security requirement isn't an object");
    // Not public: nobody can tell what was meant
    if (either.length === 0 && security.length > 0) return { access: "unsaid", ways: [] };
    const ways = either.filter((way) => Object.keys(way).length > 0).map(wayOf);
    return { access: ways.length === 0 ? "public" : ways.length < either.length ? "optional" : "protected", ways };
  };
  /** By the list itself, which thousands of operations can inherit, and then by what is in it. */
  const known = new Map<unknown, number>();
  const byText = new Map<string, number>();
  const requirementOf = (security: unknown): number => {
    const before = known.get(security);
    if (before !== undefined) return before;
    isUnsure = false;
    const found = read(security);
    const key = JSON.stringify([isUnsure, found]);
    const at = byText.get(key) ?? requirements.push(found) - 1;
    byText.set(key, at);
    if (isUnsure) unsure.add(at);
    known.set(security, at);
    return at;
  };

  const tagLists = new Map<unknown, readonly string[]>();
  const tagsOf = ({ value }: Place): readonly string[] => {
    const tags = isObj(value) ? value["tags"] : undefined;
    const found = tagLists.get(tags) ?? (Array.isArray(tags) ? tags.filter((t) => typeof t === "string") : []);
    tagLists.set(tags, found);
    return found;
  };

  const own = (place: Place) => (isObj(place.value) ? place.value["security"] : undefined);
  /** By the path item, which thousands of paths can share. */
  const items = new Map<unknown, { readonly operations: ReadonlyMap<string, Place>; readonly unclear: readonly string[]; /** Not even the names of the methods can be read. */ readonly isLost: boolean; readonly methods: readonly string[] }>();
  const operationsOf = (item: Place) => {
    const before = items.get(item.value);
    if (before !== undefined) return before;
    const operations = new Map<string, Place>();
    const unclear = new Set<string>();
    for (const [method, place] of operationsIn(places, item, family)) {
      // `additionalOperations` can't have what has a field of its own
      if (operations.has(method)) unclear.add(method);
      else operations.set(method, place);
      if (!isObj(place.value) || place.value["$ref"] !== undefined) unclear.add(method);
    }
    const more = family === "3.2" && isObj(item.value) ? item.value["additionalOperations"] : undefined;
    const isLost = more !== undefined && (!isObj(more) || more["$ref"] !== undefined);
    if (isLost) unclear.add("additionalOperations");
    else if (isObj(more)) for (const [method, value] of Object.entries(more)) if (!operations.has(method) || (isObj(value) && value["$ref"] !== undefined)) unclear.add(method);
    const found = { operations, unclear: [...unclear], isLost, methods: [...operations.keys()] };
    items.set(item.value, found);
    return found;
  };
  const lists = new WeakMap<readonly string[], string>();
  /** Names of methods for people: they can have any length. Once for each list, which thousands of paths can share. */
  const listOf = (methods: readonly string[]): string => {
    const known = lists.get(methods);
    if (known !== undefined) return known;
    const isCut = methods.length > MOST_BESIDE || methods.some((m) => m.length > MOST_METHOD);
    const names = methods.slice(0, MOST_BESIDE).map((m) => (m.length > MOST_METHOD ? `${m.slice(0, MOST_METHOD)}…` : m)).join(", ");
    const found = isCut ? `${names}, … (${methods.length} in all, ${fingerprint(methods)})` : names;
    lists.set(methods, found);
    return found;
  };
  const few = (methods: readonly string[]) => (methods.length > MOST_BESIDE ? undefined : methods);
  const operations: AccessOperation[] = [];
  /** Operations that aren't listed because there are too many. */
  let more = 0;
  const isFull = () => operations.length >= MOST_OPERATIONS || names > MOST_NAMES;
  const written = places.at(places.root, "paths");
  if (written === undefined && isObj(places.root.value) && places.root.value["paths"] !== undefined) unlisted("the paths can't be read, so they aren't listed");
  for (const [path, value] of Object.entries(isObj(written?.value) ? written.value : {})) {
    if (path.startsWith("x-")) continue;
    const item = path.startsWith("/") ? places.at(written, path) : undefined;
    if (item === undefined) {
      unlisted(`the operations of ${path} can't be read, so they aren't listed`, path);
      continue;
    }
    const found = operationsOf(item);
    const unread: string[] = [];
    let n = 0;
    for (const [method, place] of found.operations) {
      if (isFull()) {
        more += found.operations.size - n;
        break;
      }
      n++;
      const id = text(place, "operationId");
      const said = own(place);
      const requirement = requirementOf(said === undefined ? own(places.root) : said);
      if (unsure.has(requirement)) unread.push(method);
      const required = requirements[requirement] as AccessRequirement;
      const operation = { ...(id !== undefined ? { id } : {}), method, path, access: required.access, requirement, inherited: said === undefined };
      operations.push(operation);
      visitor?.operation(operation, required, { uri: place.uri, pointer: said === undefined ? place.pointer : [...place.pointer, "security"], tags: tagsOf(place) });
    }
    // The list has the reasons already
    if (unread.length > 0) visitor?.unlisted(`the security of some operations of ${path} can't be read: ${listOf(unread)}`, path, few(unread));
    if (found.unclear.length > 0) unlisted(`nobody can tell what some operations of ${path} ask for, because of their method or a $ref: ${listOf(found.unclear)}`, path, found.isLost ? undefined : few(found.unclear));
    // Tools disagree on what is next to a reference, and there can be several one after the other
    const beside: (readonly string[])[] = [];
    let at: Place | undefined = { uri: written?.uri ?? "", pointer: [...(written?.pointer ?? []), path], value };
    for (let hops = 0; at !== undefined && isObj(at.value) && typeof at.value["$ref"] === "string" && hops < 32; hops++) {
      const { methods } = operationsOf(at);
      if (methods.length > 0) beside.push(methods);
      at = places.resolve(at.uri, at.value["$ref"], at.pointer);
    }
    if (beside.length > 0) unlisted(`${path} has a $ref and operations next to it, which aren't listed: ${beside.map(listOf).join(", ")}`, path, beside.every((b) => few(b) !== undefined) ? beside.flat() : undefined);
  }
  if (more > 0) unlisted(`the API is too large, so ${more.toLocaleString("en-US")} of its operations aren't listed`);
  for (const [name, scheme] of schemes) if (scheme === null) problems.add(`there is no security scheme ${JSON.stringify(name)}`);
  return { operations, requirements, schemes: Object.fromEntries(schemes), problems: [...problems] };
}

function aboutScheme(scheme: Place | undefined): AccessScheme | null {
  if (scheme === undefined) return null;
  const type = text(scheme, "type");
  if (type === "apiKey") return { about: `API key in ${text(scheme, "in") ?? "?"} ${JSON.stringify(text(scheme, "name") ?? "")}`, addresses: [] };
  if (type === "http") return { about: `HTTP ${(text(scheme, "scheme") ?? "?").toLowerCase()}`, addresses: [] };
  return { about: TYPES.get(type ?? "") ?? type ?? "of no type", addresses: isObj(scheme.value) ? addressesOf(scheme.value) : [] };
}

const TYPES: ReadonlyMap<string, string> = new Map([["basic", "HTTP basic"], ["oauth2", "OAuth 2"], ["openIdConnect", "OpenID Connect"], ["mutualTLS", "client certificate"]]);
/** What Swagger 2.0 calls them. */
const FLOWS: ReadonlyMap<string, string> = new Map([["accessCode", "authorizationCode"], ["application", "clientCredentials"]]);
const NAMED_FLOWS = ["implicit", "password", "clientCredentials", "authorizationCode", "deviceAuthorization"];
const ADDRESSES = ["openIdConnectUrl", "oauth2MetadataUrl", "authorizationUrl", "deviceAuthorizationUrl", "tokenUrl", "refreshUrl"];

function addressesOf(scheme: Readonly<Record<string, unknown>>): string[] {
  const { flow, flows } = scheme;
  const from = (value: unknown, name: string) => (isObj(value) ? ADDRESSES.flatMap((key) => (typeof value[key] === "string" ? [`${name}${key} ${value[key]}`] : [])) : []);
  return [
    ...from(scheme, typeof flow === "string" ? `${FLOWS.get(flow) ?? flow} ` : ""),
    ...(isObj(flows) ? NAMED_FLOWS.flatMap((name) => from(flows[name], `${name} `)) : []),
  ].sort(byText);
}
