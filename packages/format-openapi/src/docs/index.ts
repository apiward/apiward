/** What an OpenAPI description tells the readers of an API (ADR 0010). */
import { ApiTooLarge, type ApiDocs, type ApiGraph, type DocsEntry, type DocsGroup, type DocsMedia, type DocsOperation, type DocsOverview, type DocsParameter, type Meaning } from "@apiward/engine";
import { fewPathsIn } from "../mock/index.ts";
import { flag, isObj, Places, serverUrl, step, text, written, type Place } from "../mock/place.ts";
import { RequestCheck, strings } from "../mock/request.ts";
import { requirementsOf, schemeOf } from "../mock/security.ts";
import { placeOf, type Family } from "../types.ts";
import { isText, SchemaDocs } from "./schema.ts";

export function docsOpenApi(graph: ApiGraph, family: Family, version: string, meanings: readonly Meaning[] = []): ApiDocs {
  return new Docs(new Places(graph, family), family, version, meanings);
}

interface Found {
  readonly entry: DocsEntry;
  readonly items: readonly Place[];
  readonly place: Place;
}

/** Places of operations in all groups together. */
const MOST_LISTED = 2_000_000;

/** The case of a header doesn't matter. */
const meaningKey = (place: string | undefined, name: string) => `${place} ${place === "header" ? name.toLowerCase() : name}`;

class Docs implements ApiDocs {
  private readonly places: Places;
  private readonly family: Family;
  private readonly version: string;
  private readonly schemas: SchemaDocs;
  private readonly found: readonly Found[];
  private readonly groups: readonly DocsGroup[];
  private readonly maps: readonly ("paths" | "webhooks")[];
  private readonly meanings: ReadonlyMap<string, string>;

  constructor(places: Places, family: Family, version: string, meanings: readonly Meaning[]) {
    this.places = places;
    this.family = family;
    this.version = version;
    this.meanings = new Map(meanings.map(([place, name, means]) => [meaningKey(place, name), means]));
    this.schemas = new SchemaDocs(places, family === "2.0" || family === "3.0", new Map(meanings.flatMap(([place, name, means]) => (place === "property" ? [[name, means]] : []))));
    const found = ({ path, items, operations }: ReturnType<typeof fewPathsIn>[number], webhook: boolean): Found[] =>
      operations.map(([method, place]) => ({ entry: { method, path, ...optional("title", text(place, "summary")), deprecated: flag(place, "deprecated"), webhook }, items, place }));
    this.maps = family === "2.0" || family === "3.0" ? ["paths"] : ["paths", "webhooks"];
    this.found = this.maps.flatMap((key) => fewPathsIn(places, family, key).flatMap((p) => found(p, key === "webhooks")));
    this.groups = this.grouped();
  }

  overview(): DocsOverview {
    const { places } = this;
    const { root } = places;
    const info = places.at(root, "info");
    const schemes = this.family === "2.0" ? places.entries(root, "securityDefinitions") : places.entries(places.at(root, "components"), "securitySchemes");
    const [contact, license, more] = [places.at(info, "contact"), places.at(info, "license"), places.at(root, "externalDocs")];
    const [name, url] = [text(license, "name"), text(more, "url")];
    const asked = { ...optional("name", text(contact, "name")), ...optional("url", text(contact, "url")), ...optional("email", text(contact, "email")) };
    return {
      title: text(info, "title") ?? "",
      ...optional("version", written(info, "version")),
      format: `${this.family === "2.0" ? "Swagger" : "OpenAPI"} ${this.version}`,
      ...optional("about", text(info, "description")),
      servers: this.servers(),
      security: schemes.map(([name, scheme]) => ({ name, how: howOf(scheme), ...optional("about", text(scheme, "description")) })),
      groups: this.groups,
      operations: this.found.map((f) => f.entry),
      ...this.lostPaths(),
      ...(Object.keys(asked).length > 0 ? { contact: asked } : {}),
      ...(name !== undefined ? { license: { name, ...optional("url", text(license, "url")) } } : {}),
      ...optional("terms", text(info, "termsOfService")),
      ...(url !== undefined ? { more: { url, ...optional("about", text(more, "description")) } } : {}),
    };
  }

  private lostPaths(): Pick<DocsOverview, "lost"> {
    const lost = this.maps.flatMap((key) => {
      const map = this.places.at(this.places.root, key);
      const names = isObj(map?.value) ? Object.keys(map.value) : [];
      return names.filter((name) => (key === "webhooks" || name.startsWith("/")) && this.lostRef(step(map as Place, name)) !== undefined);
    });
    return lost.length > 0 ? { lost } : {};
  }

  /** The `$ref` of a place, if it leads nowhere. */
  private lostRef(place: Place | undefined): string | undefined {
    const ref = isObj(place?.value) ? place.value["$ref"] : undefined;
    return typeof ref === "string" && this.places.at(place) === undefined ? ref : undefined;
  }

  /** What of an operation can't be shown. A schema says it where it is. */
  private lostIn(items: readonly Place[], operation: Place): Pick<DocsOperation, "lost"> {
    const lost = new Set<string>();
    /** What is there, if it can be read. */
    const look = (place: Place | undefined): Place | undefined => {
      const ref = this.lostRef(place);
      if (ref !== undefined) lost.add(ref);
      return place && this.places.at(place);
    };
    const inside = (owner: Place | undefined, key: string): (Place | undefined)[] => {
      const map = owner && step(owner, key);
      if (typeof map?.value !== "object" || map.value === null) return [];
      if (Array.isArray(map.value)) return map.value.map((_, i) => step(map, i));
      // In `responses` those are extensions
      return Object.keys(map.value).flatMap((name) => (key === "responses" && name.startsWith("x-") ? [] : [step(map, name)]));
    };
    const withMedia = (place: Place | undefined) => {
      const whole = look(place);
      for (const media of inside(whole, "content")) look(media);
      return whole;
    };
    for (const owner of [operation, ...items]) for (const p of inside(owner, "parameters")) withMedia(p);
    withMedia(step(operation, "requestBody"));
    for (const response of inside(operation, "responses")) for (const header of inside(withMedia(response), "headers")) withMedia(header);
    return lost.size > 0 ? { lost: [...lost] } : {};
  }

  private servers(): DocsOverview["servers"] {
    const { places } = this;
    const { root } = places;
    if (this.family === "2.0") {
      const host = text(root, "host");
      const base = text(root, "basePath") ?? "";
      if (host === undefined) return base === "" ? [] : [{ url: base }];
      return (strings(root, "schemes") ?? ["https"]).map((scheme) => ({ url: `${scheme}://${host}${base === "/" ? "" : base}` }));
    }
    return this.serversOf(root);
  }

  private serversOf(place: Place): DocsOverview["servers"] {
    return this.places.list(place, "servers").map((server) => ({ url: serverUrl(this.places, server), ...optional("about", text(server, "description")) }));
  }

  /** By their tags, first the ones that the description lists. */
  private grouped(): DocsGroup[] {
    const groups = new Map<string, { name: string; about?: string; operations: number[] }>();
    for (const tag of this.places.list(this.places.root, "tags")) {
      const name = text(tag, "name");
      if (name !== undefined) groups.set(name, { name: text(tag, "summary") ?? name, ...optional("about", text(tag, "description")), operations: [] });
    }
    const others: number[] = [];
    const hooks: number[] = [];
    let listed = 0;
    this.found.forEach(({ entry, place }, i) => {
      const tags = new Set(strings(place, "tags") ?? []);
      if ((listed += tags.size) > MOST_LISTED) throw new ApiTooLarge("the operations have too many tags to list them all");
      if (entry.webhook) hooks.push(i);
      else if (tags.size === 0) others.push(i);
      else for (const name of tags) {
        const group = groups.get(name) ?? { name, operations: [] };
        groups.set(name, group);
        group.operations.push(i);
      }
    });
    return [...[...groups.values()].filter((g) => g.operations.length > 0), ...(others.length > 0 ? [{ name: "", operations: others }] : []), ...(hooks.length > 0 ? [{ name: "Webhooks", operations: hooks }] : [])];
  }

  operation(index: number): DocsOperation | undefined {
    const found = this.found[index];
    if (found === undefined) return undefined;
    const { places, family } = this;
    const { entry, items, place } = found;
    this.schemas.begin();
    const check = new RequestCheck(places, family, items, place);
    const link = places.at(place, "externalDocs");
    const url = text(link, "url");
    const sent = check.parameters.find((p) => p.in === "body");
    const servers = family === "2.0" ? [] : [place, ...items].map((p) => this.serversOf(p)).find((list) => list.length > 0) ?? [];
    const about = text(family === "2.0" ? sent?.place : places.at(place, "requestBody"), "description");
    return {
      ...entry,
      ...this.lostIn(items, place),
      ...optional("about", [place, ...items].map((p) => text(p, "description")).find((t) => t !== undefined)),
      ...optional("id", text(place, "operationId")),
      ...(url !== undefined ? { link: { url, ...optional("about", text(link, "description")) } } : {}),
      ...(servers.length > 0 ? { servers } : {}),
      security: requirementsOf(places, place).map((r) => Object.entries(r).map(([name, scopes]) => ({ name, how: howOf(schemeOf(places, name)), scopes: Array.isArray(scopes) ? scopes.filter((s) => typeof s === "string") : [] }))),
      parameters: check.parameters.filter((p) => p.in !== "body").map((p) => this.parameter(p.name, p.in, p.place)),
      ...(check.body !== undefined ? { body: { required: check.body.required, ...optional("about", about), media: this.media(check.body.media) } } : {}),
      responses: places.entries(place, "responses").map(([name, response]) => ({
        name,
        ...optional("about", text(response, "description") ?? text(response, "summary")),
        headers: places.entries(response, "headers").map(([header, p]) => this.parameter(header, "header", p)),
        media: this.media(family === "2.0" ? this.oldMedia(place, response) : places.entries(response, "content").map(([type, p]) => ({ type, place: p }))),
      })),
    };
  }

  private oldMedia(operation: Place, response: Place): { type: string; place: Place }[] {
    if (step(response, "schema") === undefined) return [];
    return (strings(operation, "produces") ?? strings(this.places.root, "produces") ?? ["application/json"]).map((type) => ({ type, place: response }));
  }

  private media(list: readonly { readonly type: string; readonly place: Place }[]): DocsMedia[] {
    return list.map(({ type, place }) => {
      const schema = step(place, "schema") ?? step(place, "itemSchema");
      return { type, ...(schema !== undefined ? { schema: this.schemas.show(schema) } : {}) };
    });
  }

  private parameter(name: string, where: string, place: Place): DocsParameter {
    // In Swagger 2.0, a parameter or header is its own schema, and its description isn't told twice
    const content = this.places.entries(place, "content")[0]?.[1];
    const schema = step(place, "schema") ?? (content && step(content, "schema")) ?? (this.family === "2.0" ? place : undefined);
    const { about: inSchema, ...shown } = schema === undefined ? { type: "any", facts: [], about: undefined } : this.schemas.show(schema);
    const own = text(place, "description");
    const about = (isText(own) ? own : undefined) ?? (schema && this.schemas.description(schema)) ?? this.meanings.get(meaningKey(placeOf(where), name)) ?? inSchema;
    const example = isObj(place.value) && place.value["example"] !== undefined ? { example: plain(place.value["example"]) } : {};
    return { name, in: where, required: flag(place, "required") || where === "path", deprecated: flag(place, "deprecated"), ...optional("about", about), schema: { ...shown, ...example } };
  }

  writtenAt(index: number) {
    const found = this.found[index];
    if (found === undefined) return [];
    const paths = this.places.at(this.places.root, found.entry.webhook ? "webhooks" : "paths");
    const named = paths && step(paths, found.entry.path);
    return [found.place, ...found.items, ...(named !== undefined ? [named] : [])].map(({ uri, pointer }) => ({ uri, pointer }));
  }

  schema(key: string) {
    return this.schemas.byKey(key);
  }
}

const plain = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

function optional<K extends string>(key: K, value: string | undefined): { readonly [P in K]?: string } {
  return (value === undefined || value === "" ? {} : { [key]: value }) as { readonly [P in K]?: string };
}

function howOf(scheme: Place | undefined): string {
  const type = text(scheme, "type");
  switch (type) {
    case "apiKey":
      return `API key in the ${text(scheme, "in") ?? "header"} ${JSON.stringify(text(scheme, "name") ?? "")}`;
    case "basic":
      return "User name and password (HTTP Basic)";
    case "http": {
      const name = text(scheme, "scheme") ?? "";
      const format = text(scheme, "bearerFormat");
      return name.toLowerCase() === "basic" ? "User name and password (HTTP Basic)" : name.toLowerCase() === "bearer" ? `Bearer token${format === undefined ? "" : ` (${format})`}` : `HTTP ${name}`;
    }
    case "oauth2":
      return "OAuth 2";
    case "openIdConnect":
      return "OpenID Connect";
    case "mutualTLS":
      return "Client certificate (mutual TLS)";
    default:
      return scheme === undefined ? "The description doesn't say how" : (type ?? "");
  }
}
