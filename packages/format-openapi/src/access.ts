/** The credentials that each operation asks for. OpenAPI has them for the whole API, and an operation can have its own instead. */
import type { AccessOperation, AccessWay, ApiAccess, ApiGraph } from "@apiward/engine";
import { pathsIn } from "./mock/index.ts";
import { isObj, Places, text, type Place } from "./mock/place.ts";
import { schemeOf } from "./mock/security.ts";
import type { Family } from "./types.ts";

/** Each operation is listed with all of them, and thousands of operations can share one list. */
const MOST_WAYS = 50;
const MOST_NAMES = 50;

export function accessOf(graph: ApiGraph, family: Family): ApiAccess {
  const places = new Places(graph, family);
  const schemes = new Map<string, string | null>();
  let isCut = false;
  let isWrong = false;
  const first = <T>(list: readonly T[], most: number) => {
    isCut ||= list.length > most;
    return list.slice(0, most);
  };
  const known = new Map<unknown, Pick<AccessOperation, "access" | "ways">>();
  const read = (security: unknown): Pick<AccessOperation, "access" | "ways"> => {
    if (!Array.isArray(security)) return { access: "unsaid", ways: [] };
    const before = known.get(security);
    if (before !== undefined) return before;
    const either = security.filter(isObj);
    if (either.length < security.length) isWrong = true;
    if (either.length === 0 && security.length > 0) return { access: "unsaid", ways: [] };
    const ways = first(either.filter((way) => Object.keys(way).length > 0), MOST_WAYS).map((way): AccessWay =>
      first(Object.entries(way), MOST_NAMES).map(([scheme, scopes]) => {
        if (!schemes.has(scheme)) schemes.set(scheme, aboutScheme(schemeOf(places, scheme)));
        return { scheme, scopes: Array.isArray(scopes) ? first(scopes.filter((s) => typeof s === "string"), MOST_NAMES) : [] };
      }));
    const isOpen = either.length === 0 || either.some((way) => Object.keys(way).length === 0);
    const found = { access: ways.length === 0 ? "public" : isOpen ? "optional" : "protected", ways } as const;
    known.set(security, found);
    return found;
  };
  const own = (place: Place) => (isObj(place.value) ? place.value["security"] : undefined);
  const paths = pathsIn(places, family);
  const listed = new Set(paths.map((p) => p.path));
  const all = isObj(places.root.value) ? places.root.value["paths"] : undefined;
  const lost = Object.keys(isObj(all) ? all : {}).filter((path) => path.startsWith("/") && !listed.has(path));
  const operations = paths.flatMap(({ path, operations: found }) =>
    found.map(([method, place]): AccessOperation => {
      const id = text(place, "operationId");
      const said = own(place);
      return { ...(id !== undefined ? { id } : {}), method, path, ...read(said ?? own(places.root)), inherited: said === undefined };
    }));
  return {
    operations,
    schemes: Object.fromEntries(schemes),
    problems: [
      ...lost.slice(0, MOST_NAMES).map((path) => `the operations of ${path} can't be read, so they aren't listed`),
      ...(lost.length > MOST_NAMES ? [`${lost.length - MOST_NAMES} more such paths`] : []),
      ...(isWrong ? ["a security requirement isn't an object, so it isn't counted; apiward check says where"] : []),
      ...[...schemes].flatMap(([name, about]) => (about === null ? [`there is no security scheme ${JSON.stringify(name)}`] : [])),
      ...(isCut ? [`an operation has more than ${MOST_WAYS} ways to get access, or one with more than ${MOST_NAMES} names; the rest isn't listed`] : []),
    ],
  };
}

function aboutScheme(scheme: Place | undefined): string | null {
  if (scheme === undefined) return null;
  const type = text(scheme, "type");
  if (type === "apiKey") return `API key in ${text(scheme, "in") ?? "?"} ${JSON.stringify(text(scheme, "name") ?? "")}`;
  if (type === "http") return `HTTP ${(text(scheme, "scheme") ?? "?").toLowerCase()}`;
  return TYPES.get(type ?? "") ?? type ?? "of no type";
}

const TYPES: ReadonlyMap<string, string> = new Map([["basic", "HTTP basic"], ["oauth2", "OAuth 2"], ["openIdConnect", "OpenID Connect"], ["mutualTLS", "client certificate"]]);
