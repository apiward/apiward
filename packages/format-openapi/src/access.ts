/** The credentials that each operation asks for. OpenAPI has them for the whole API, and an operation can have its own instead. */
import type { AccessVisitor, AccessOperation, AccessRequirement, AccessScheme, AccessWay, ApiAccess, ApiGraph } from "@apiward/engine";
import { operationsIn, pathsIn } from "./mock/index.ts";
import { isObj, Places, text, type Place } from "./mock/place.ts";
import { schemeOf } from "./mock/security.ts";
import type { Family } from "./types.ts";

export function accessOf(graph: ApiGraph, family: Family, visitor?: AccessVisitor): ApiAccess {
  const places = new Places(graph, family);
  const schemes = new Map<string, AccessScheme | null>();
  const requirements: AccessRequirement[] = [];
  const problems = new Set<string>();
  const unlisted = (problem: string) => {
    problems.add(problem);
    visitor?.unlisted(problem);
  };
  const wrong = (what: string) => void problems.add(`${what}, so the list can be wrong; apiward check says where`);

  const wayOf = (way: object): AccessWay =>
    Object.entries(way).map(([scheme, scopes]) => {
      if (!schemes.has(scheme)) schemes.set(scheme, aboutScheme(schemeOf(places, scheme)));
      const names = Array.isArray(scopes) ? scopes.filter((s) => typeof s === "string") : [];
      if (!Array.isArray(scopes) || names.length < scopes.length) wrong("the scopes of a security scheme aren't a list of texts");
      return { scheme, scopes: names };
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
    const found = read(security);
    const key = JSON.stringify(found);
    const at = byText.get(key) ?? requirements.push(found) - 1;
    byText.set(key, at);
    known.set(security, at);
    return at;
  };

  const own = (place: Place) => (isObj(place.value) ? place.value["security"] : undefined);
  const paths = pathsIn(places, family);
  const operations = paths.flatMap(({ path, operations: found }) =>
    found.map(([method, place]): AccessOperation => {
      const id = text(place, "operationId");
      const said = own(place);
      const requirement = requirementOf(said === undefined ? own(places.root) : said);
      const required = requirements[requirement] as AccessRequirement;
      const operation = { ...(id !== undefined ? { id } : {}), method, path, access: required.access, requirement, inherited: said === undefined };
      visitor?.operation(operation, required, { uri: place.uri, pointer: said === undefined ? place.pointer : [...place.pointer, "security"], tags: () => tagsOf(place) });
      return operation;
    }));

  const listed = new Set(paths.map((p) => p.path));
  const written = places.at(places.root, "paths");
  if (written === undefined && isObj(places.root.value) && places.root.value["paths"] !== undefined) unlisted("the paths can't be read, so they aren't listed");
  for (const [path, item] of Object.entries(isObj(written?.value) ? written.value : {})) {
    if (path.startsWith("x-")) continue;
    if (!listed.has(path)) unlisted(`the operations of ${path} can't be read, so they aren't listed`);
    else if (isObj(item) && item["$ref"] !== undefined) {
      // Tools disagree on what is next to a reference
      const beside = operationsIn(places, { uri: written?.uri ?? "", pointer: [...(written?.pointer ?? []), path], value: item }, family).map(([method]) => method);
      if (beside.length > 0) unlisted(`${path} has a $ref and operations next to it, which aren't listed: ${beside.join(", ")}`);
    }
  }
  for (const [name, scheme] of schemes) if (scheme === null) problems.add(`there is no security scheme ${JSON.stringify(name)}`);
  return { operations, requirements, schemes: Object.fromEntries(schemes), problems: [...problems] };
}

function tagsOf({ value }: Place): string[] {
  const tags = isObj(value) ? value["tags"] : undefined;
  return Array.isArray(tags) ? tags.filter((t) => typeof t === "string") : [];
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
  ].sort();
}
