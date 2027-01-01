import type { AccessClass } from "../access-policy.ts";
import { isForGraphql } from "../api-names.ts";
import type { Dictionary } from "../dictionary.ts";
import { isForGraphql as isEntryForGraphql, PARAMETER_PLACES, ROOT_TYPES, unusedRequirements, type Requirement } from "../require.ts";
import { fitsName } from "../operation-filter.ts";
import { resolveUri } from "../host.ts";
import { at, positionAt, toValue, type Document, type Node, type Position, type PointerSegment } from "../model.ts";
import { readsCompanions, type ApiSpec, type CheckOptions, type CheckResult } from "../engine.ts";
import type { Rule, SeveritySetting } from "../rules.ts";
import { compileSchema, type CompiledSchema } from "../schema/index.ts";
import { parseJson } from "../syntax/json.ts";
import { parseYaml } from "../syntax/yaml/index.ts";
import { formatOf } from "./unused-rules.ts";
import configSchema from "./config-v1.json" with { type: "json" };

/** File names searched for, in order, in the working directory and its parents. */
export const CONFIG_FILES = [".apiward.yaml", ".apiward.yml", ".apiward.json"] as const;

export type ApiStatus = "active" | "deprecated" | "retired";

/** What an API must fulfil to pass; everything else is only reported. */
export interface Gate {
  /** Rule IDs, `acme/*`, `specification` or `breaking-changes`. */
  readonly mandatory: readonly string[];
  /** Whether a request to the service may accept breaking changes with a reason. */
  readonly acceptBreaking: boolean;
  /** Whether a precheck without a `base` to compare with fails. */
  readonly requireBase: boolean;
}

/** Rules for one purpose, such as the descriptions that go to a gateway. Nothing of the project's own rules is in it. */
export interface RuleSet {
  readonly extends: readonly string[];
  readonly rules: Readonly<Record<string, unknown>>;
  readonly gate?: Gate;
  /** The APIs a request may ask for it with, such as `*-gateway`. Left out: all. */
  readonly onlyFor?: readonly string[];
}

/** Which access tokens `apiward serve` accepts. */
export interface OAuth2Settings {
  readonly issuer: string;
  readonly audience: string;
  readonly scopes: readonly string[];
}

export interface ApiConfig {
  readonly id: string;
  readonly format?: string;
  /** Absolute URI of the entry file (entry-plus-references formats). */
  readonly entry?: string;
  /** Globs, relative to the config file, for file-set formats (GraphQL). */
  readonly files?: readonly string[];
  /** Where a GraphQL API is called: a path or an address. */
  readonly endpoint?: string;
  /** Absolute URIs of decK files with the plugins for this API, which `apiward:kong` and the rules for leaked credentials read too. */
  readonly kong?: readonly string[];
  /** By the name of a client: the absolute URI of the file with what it uses. */
  readonly consumers?: Readonly<Record<string, string>>;
  readonly status: ApiStatus;
  readonly sunset?: string;
  readonly supersedes?: string;
  /** Absolute URI of the baseline file. */
  readonly baseline: string;
  /** Raw per-API rule map (overrides or new rules). */
  readonly rules?: Readonly<Record<string, unknown>>;
  /** Replaces the project's gate for this API. */
  readonly gate?: Gate;
  /** The rule set that is used instead of the project's rules. */
  readonly ruleset?: string;
  /** The largest size for `apiward tools`. */
  readonly maxToolCharacters?: number;
  readonly generated: boolean;
}

export interface ProjectConfig {
  /** URI of the config file. */
  readonly uri: string;
  /** Directory URI that relative paths resolve against (ends with "/"). */
  readonly root: string;
  readonly engine?: string;
  readonly extends: readonly string[];
  readonly context: string;
  readonly apis: readonly ApiConfig[];
  readonly shared: readonly string[];
  /** Raw `rules:` map, compiled by the custom-rules compiler. */
  readonly rules: Readonly<Record<string, unknown>>;
  readonly gate?: Gate;
  /** The access policy, in the order in which the classes are tried. */
  readonly access?: readonly AccessClass[];
  /** For `apiward dictionary`: names that may differ between APIs, with the reasons. */
  readonly mayDiffer?: Readonly<Record<string, string>>;
  /** Absolute URI of the file with the registered names. */
  readonly dictionary?: string;
  readonly rulesets: Readonly<Record<string, RuleSet>>;
  /** Settings of `apiward serve`. */
  readonly service: { readonly oauth2?: OAuth2Settings };
  /** Set when this is the part of the config for one rule set (`viewsOf`). */
  readonly ruleset?: string;
  /** Absolute URI of the waivers file. */
  readonly waivers: string;
  readonly remote: { readonly allow: boolean; readonly hosts: readonly string[] };
  readonly output: Readonly<Record<string, readonly string[]>>;
  /** Parsed config document, so later stages can point errors at config positions. */
  readonly doc: Document;
  /** Fields that are set and do nothing yet, such as "mock". */
  readonly unused: readonly string[];
  /** What operations have to have. */
  readonly require?: readonly Requirement[];
  /** Names in the access policy that fit no API here. */
  readonly unmatched: readonly string[];
  /** All APIs of the project are GraphQL, also those of other rule sets. */
  readonly onlyGraphql: boolean;
}

/** A problem in the config file itself (exit code 3). */
export interface ConfigError {
  readonly uri: string;
  readonly pointer: string;
  readonly message: string;
  readonly start?: Position;
}

/** A file with settings, if it is as its schema says. */
export function readSettings(text: string, uri: string, schema: CompiledSchema, what: string): { doc?: Document; errors: ConfigError[] } {
  const parsed = /\.json$/i.test(uri) ? parseJson(text, uri) : parseYaml(text, uri);
  const doc = parsed.doc;
  const errors: ConfigError[] = parsed.diagnostics.map((d) => ({
    uri,
    pointer: "",
    message: d.message,
    ...(d.start !== undefined && doc ? { start: positionAt(doc, d.start) } : {}),
  }));
  if (doc === undefined || errors.length > 0) return { errors };

  if (doc.root.kind !== "object") {
    return { errors: [{ uri, pointer: "", message: `the ${what} must be a mapping (key: value pairs)`, start: positionAt(doc, doc.root.range.start) }] };
  }

  for (const err of schema.validate(doc.root)) {
    errors.push({
      uri,
      pointer: pointerOf(err.instancePointer),
      // `property "x" is not allowed` is reported on x itself; name the parent instead.
      message: `${readable(err.instancePointer.slice(0, err.message.startsWith(`property ${JSON.stringify(String(err.instancePointer.at(-1)))}`) ? -1 : undefined))}${err.message}`,
      start: positionAt(doc, err.instance.range.start),
    });
  }
  if (errors.length > 0) return { errors: dedupe(errors) };
  return { doc, errors };
}

let validator: CompiledSchema | undefined;

/**
 * Parse and validate `.apiward.yaml` / `.apiward.json` text (FR-IN-7, configuration.md). With `settingsOnly`, an
 * API needs no files: the service gets them with each request.
 */
export function loadConfig(text: string, uri: string, options: { readonly settingsOnly?: boolean } = {}): { config?: ProjectConfig; errors: ConfigError[] } {
  validator ??= compileSchema(configSchema, { dialect: "2020-12", baseUri: configSchema.$id });
  const { doc, errors } = readSettings(text, uri, validator, "config");
  if (doc === undefined) return { errors };

  const raw = toValue(doc.root) as RawConfig;
  const root = uri.slice(0, uri.lastIndexOf("/") + 1);
  const apis: ApiConfig[] = [];
  const ids = new Set(Object.keys(raw.apis ?? {}));
  for (const [id, a] of Object.entries(raw.apis ?? {})) {
    if (a.entry === undefined && a.files === undefined && options.settingsOnly !== true) errors.push(errorAt(doc, ["apis", id], `apis.${id}: needs entry (the main file) or files`));
    if (a.kong !== undefined && a.files !== undefined) errors.push(errorAt(doc, ["apis", id, "kong"], `apis.${id}.kong: only for an API with an entry (OpenAPI)`));
    if (a.endpoint !== undefined && a.format === "openapi") errors.push(misplacedEndpoint(doc, id));
    if (a.supersedes !== undefined && !ids.has(a.supersedes)) {
      errors.push(errorAt(doc, ["apis", id, "supersedes"], `apis.${id}.supersedes: unknown API "${a.supersedes}"`));
    }
    if (a.ruleset !== undefined && !Object.hasOwn(raw.rulesets ?? {}, a.ruleset)) {
      const names = Object.keys(raw.rulesets ?? {});
      errors.push(errorAt(doc, ["apis", id, "ruleset"], `apis.${id}.ruleset: there is no rule set "${a.ruleset}" (${names.length === 0 ? "add it under rulesets" : `there ${names.length === 1 ? "is" : "are"} ${names.join(", ")}`})`));
    }
    if (a.supersedes === id) errors.push(errorAt(doc, ["apis", id, "supersedes"], `apis.${id}: an API can't supersede itself`));
    apis.push({
      id,
      ...(a.format !== undefined ? { format: a.format } : {}),
      ...(a.entry !== undefined ? { entry: resolveUri(root, a.entry) } : {}),
      ...(a.files !== undefined ? { files: a.files } : {}),
      ...(a.endpoint !== undefined ? { endpoint: a.endpoint } : {}),
      ...(a.kong !== undefined ? { kong: a.kong.map((path) => resolveUri(root, path)) } : {}),
      ...(a.consumers !== undefined ? { consumers: Object.fromEntries(Object.entries(a.consumers).map(([name, path]) => [name, resolveUri(root, path)])) } : {}),
      status: a.status ?? "active",
      ...(a.sunset !== undefined ? { sunset: a.sunset } : {}),
      ...(a.supersedes !== undefined ? { supersedes: a.supersedes } : {}),
      baseline: resolveUri(root, a.baseline ?? `.apiward/baselines/${id}.json`),
      ...(a.rules !== undefined ? { rules: a.rules } : {}),
      ...(a.gate !== undefined ? { gate: gateFrom(a.gate) } : {}),
      ...(a.ruleset !== undefined ? { ruleset: a.ruleset } : {}),
      ...(a.tools?.maxCharacters !== undefined ? { maxToolCharacters: a.tools.maxCharacters } : {}),
      generated: a.generated ?? false,
    });
  }
  const classes = Object.entries(raw.access ?? {});
  const rest = classes.findIndex(([, c]) => Object.keys(c).length === 1);
  if (rest >= 0 && rest < classes.length - 1) errors.push(errorAt(doc, ["access", classes[rest + 1]?.[0] as string], `access.${classes[rest + 1]?.[0]}: nothing is left for it, because ${classes[rest]?.[0]} before it takes every operation`));
  const required = Object.entries(raw.require ?? {});
  for (const [name, r] of required) {
    const say = (message: string, ...at: (string | number)[]) => void errors.push(errorAt(doc, ["require", name, ...at], `${["require", name, ...at].join(".")}: ${message}`));
    const forGraphql = isEntryForGraphql(r);
    const forOpenapi = [...PARAMETER_PLACES, "property", "responseHeader", "responses"];
    if (forGraphql) {
      if (!r.in?.every((s) => (ROOT_TYPES as readonly string[]).includes(s))) say("query, mutation and subscription are GraphQL, and the others are OpenAPI: make an entry for each", "in");
      for (const key of forOpenapi) if (Object.hasOwn(r, key)) say("GraphQL operations don't have this", key);
      for (const side of ["only", "except"] as const) for (const key of ["methods", "tags"] as const) if (r[side]?.[key] !== undefined) say("GraphQL operations don't have this: say their names in paths, such as /login", side, key);
      if (r.field?.some((f) => f !== "description") === true) say("of GraphQL operations, this can only be description", "field");
    } else for (const key of ["directive", "argument"]) if (Object.hasOwn(r, key)) say("this is for GraphQL: say in: [query, mutation], or one of them", key);
    const needs = forGraphql ? ["directive", "argument", "field"] : [...PARAMETER_PLACES, "field", "property", "responseHeader"];
    if (![...needs, "directive", "argument", ...(forGraphql ? forOpenapi : [])].some((key) => Object.hasOwn(r, key))) say(`it has to name something that operations need: ${needs.slice(0, -1).join(", ")} or ${needs.at(-1)}`);
    if (!forGraphql && r.responses !== undefined && r.property === undefined && r.responseHeader === undefined) say("this needs property or responseHeader", "responses");
    if (r.required !== undefined && (forGraphql ? r.argument === undefined : r.header === undefined && r.query === undefined && r.cookie === undefined)) say(forGraphql ? "this is about argument, which isn't there" : "this is about header, query or cookie, and none of them is there", "required");
  }
  const cycle = lineageCycle(apis);
  if (cycle !== undefined) errors.push(errorAt(doc, ["apis", cycle[0] as string, "supersedes"], `supersedes forms a cycle: ${cycle.join(" → ")}`));
  if (errors.length > 0) return { errors };

  const { file: dictionary, mayDiffer } = raw.dictionary ?? {};
  const onlyGraphql = options.settingsOnly !== true && apis.length > 0 && apis.every((a) => formatOf(a) === "graphql");
  return {
    errors: [],
    config: {
      uri,
      root,
      ...(raw.apiward !== undefined ? { engine: raw.apiward } : {}),
      extends: raw.extends ?? ["apiward:recommended"],
      context: raw.context ?? "dev",
      apis,
      shared: raw.shared ?? [],
      rules: raw.rules ?? {},
      ...(raw.gate !== undefined ? { gate: gateFrom(raw.gate) } : {}),
      ...(mayDiffer !== undefined ? { mayDiffer } : {}),
      ...(dictionary !== undefined ? { dictionary: resolveUri(root, dictionary) } : {}),
      ...(raw.access !== undefined ? { access: classes.map(([name, c]) => ({ name, ...c })) } : {}),
      ...(raw.require !== undefined ? { require: required.map(([name, { responses, ...r }]) => ({ name, ...r, ...(responses !== undefined ? { responses: responses.map(String) } : {}) })) } : {}),
      rulesets: Object.fromEntries(
        Object.entries(raw.rulesets ?? {}).map(([name, s]) => [name, { extends: s.extends ?? [], rules: s.rules ?? {}, ...(s.gate !== undefined ? { gate: gateFrom(s.gate) } : {}), ...(s.onlyFor !== undefined ? { onlyFor: s.onlyFor } : {}) }]),
      ),
      service: raw.service?.oauth2 !== undefined ? { oauth2: { ...raw.service.oauth2, scopes: raw.service.oauth2.scopes ?? [] } } : {},
      waivers: resolveUri(root, raw.waivers ?? ".apiward/waivers.yaml"),
      remote: { allow: raw.remote?.allow ?? false, hosts: raw.remote?.hosts ?? [] },
      output: raw.output ?? {},
      doc,
      onlyGraphql,
      unmatched: [
        // The service can be asked about others
        ...(onlyGraphql ? required.filter(([, r]) => !isEntryForGraphql(r)).map(([name]) => `require.${name}: all APIs are GraphQL, and this entry is for OpenAPI: say in: [query, mutation], or one of them`) : []),
        ...[
          ...classes.map(([name, c]) => ["access", name, c.apis, false] as const),
          ...required.flatMap(([name, r]) => [["require", name, r.only?.apis, isEntryForGraphql(r)] as const, ["require", name, r.except?.apis, isEntryForGraphql(r)] as const]),
        ].flatMap(([setting, name, patterns, forGraphql]) => (patterns ?? []).flatMap((pattern) => {
          const fitting = apis.filter((a) => fitsName(pattern, a.id));
          if (fitting.length === 0) return [`${setting}.${name}: no API is called ${JSON.stringify(pattern)}`];
          return !forGraphql && !(onlyGraphql && setting === "require") && fitting.every((a) => formatOf(a) === "graphql") ? [`${setting}.${name}: ${JSON.stringify(pattern)} is GraphQL, and ${setting === "access" ? "access only checks" : "this entry is for"} OpenAPI`] : [];
        })),
      ],
      unused: [
        ...["formats", "shared", "remote", "output", "mock"].filter((f) => Object.hasOwn(raw, f)),
        ...Object.entries(raw.apis ?? {}).flatMap(([id, a]) => ["generated"].filter((f) => Object.hasOwn(a, f)).map((f) => `apis.${id}.${f}`)),
      ],
    },
  };
}

/**
 * The config once for the project's own rules, and once for each rule set: with its rules, and the APIs that use it.
 * Each of them can be prepared and checked like a config without rule sets.
 */
export function viewsOf(config: ProjectConfig): ProjectConfig[] {
  const { gate: _gate, ...shared } = config;
  return [
    { ...config, apis: config.apis.filter((a) => a.ruleset === undefined) },
    ...Object.entries(config.rulesets).map(([name, set]) => ({ ...shared, ...set, ruleset: name, apis: config.apis.filter((a) => a.ruleset === name) })),
  ];
}

/** Where the rules of a view are in the config file. */
export function viewPointer(view: ProjectConfig): string[] {
  return view.ruleset === undefined ? [] : ["rulesets", view.ruleset];
}

/** What to tell about a dictionary that has nothing to check in this project. */
export const idleDictionary = (config: Pick<ProjectConfig, "uri" | "onlyGraphql">, dictionary: Dictionary): string[] =>
  config.onlyGraphql && !isForGraphql(dictionary.in) ? [`dictionary.file in ${config.uri.replace(/^.*\//, "")}: all APIs are GraphQL, and the dictionary isn't for GraphQL: add field and argument to its in`] : [];

/** What to tell about fields that are accepted and do nothing yet, and names of APIs that aren't there. */
export function unusedFields(config: ProjectConfig): string[] {
  const file = config.uri.replace(/^.*\//, "");
  return [...config.unused.map((f) => `${f} in ${file} does nothing yet`), ...config.unmatched.map((what) => `${what} in ${file}`)];
}

/** What to tell about `kong:` files that no rule looks at. `apis`: those that are checked, and `options` what they are checked with. */
export async function unusedCompanions(view: ProjectConfig, apis: readonly ApiSpec[], options: CheckOptions, versions: readonly string[]): Promise<string[]> {
  const notes: string[] = [];
  for (const a of apis) if (a.companions !== undefined && !(await readsCompanions(a, options, versions))) notes.push(`apis.${a.id}.kong does nothing without apiward:kong in ${view.ruleset === undefined ? "extends" : `rulesets.${view.ruleset}.extends`}`);
  return notes;
}

/** Severity overrides in a rules map: `id: warn` or `id: { severity: … }` with no rule body. */
export function severityOverrides(rules: Readonly<Record<string, unknown>>): Map<string, SeveritySetting> {
  const out = new Map<string, SeveritySetting>();
  for (const [id, value] of Object.entries(rules)) {
    if (typeof value === "string") out.set(id, value as SeveritySetting);
    else if (isRecord(value) && Object.keys(value).every((k) => k === "severity") && value["severity"] !== undefined) {
      out.set(id, value["severity"] as SeveritySetting);
    }
  }
  return out;
}

interface RawGate {
  mandatory: string[];
  acceptBreaking?: boolean;
  requireBase?: boolean;
}

function gateFrom(raw: RawGate): Gate {
  return { mandatory: raw.mandatory, acceptBreaking: raw.acceptBreaking ?? false, requireBase: raw.requireBase ?? false };
}

interface RawRuleSet {
  onlyFor?: string[];
  extends?: string[];
  rules?: Record<string, unknown>;
  gate?: RawGate;
}

interface RawApi {
  format?: string;
  entry?: string;
  files?: string[];
  endpoint?: string;
  kong?: string[];
  consumers?: Record<string, string>;
  status?: ApiStatus;
  sunset?: string;
  supersedes?: string;
  baseline?: string;
  rules?: Record<string, unknown>;
  gate?: RawGate;
  ruleset?: string;
  tools?: { maxCharacters?: number };
  generated?: boolean;
}

interface RawDictionary {
  file?: string;
  mayDiffer?: Record<string, string>;
}

interface RawConfig {
  apiward?: string;
  extends?: string[];
  context?: string;
  apis?: Record<string, RawApi>;
  shared?: string[];
  rules?: Record<string, unknown>;
  gate?: RawGate;
  access?: Record<string, Omit<AccessClass, "name">>;
  require?: Record<string, Omit<Requirement, "name" | "responses"> & { readonly responses?: readonly (string | number)[] }>;
  dictionary?: RawDictionary;
  rulesets?: Record<string, RawRuleSet>;
  service?: { oauth2?: { issuer: string; audience: string; scopes?: string[] } };
  waivers?: string;
  remote?: { allow?: boolean; hosts?: string[] };
  output?: Record<string, string[]>;
}

function lineageCycle(apis: readonly ApiConfig[]): string[] | undefined {
  const next = new Map(apis.map((a) => [a.id, a.supersedes]));
  for (const start of next.keys()) {
    const path = [start];
    let cur = next.get(start);
    while (cur !== undefined) {
      if (cur === start) return [...path, cur];
      if (path.includes(cur)) break;
      path.push(cur);
      cur = next.get(cur);
    }
  }
  return undefined;
}

export function errorAt(doc: Document, path: readonly PointerSegment[], message: string): ConfigError {
  const node: Node | undefined = at(doc.root, path);
  return { uri: doc.uri, pointer: pointerOf(path), message, ...(node ? { start: positionAt(doc, node.range.start) } : {}) };
}

/** Without a `format`, only the file says that an API isn't GraphQL. */
export function misplacedEndpoint(doc: Document, id: string): ConfigError {
  return errorAt(doc, ["apis", id, "endpoint"], `apis.${id}.endpoint: only for GraphQL; an OpenAPI description has servers`);
}

function pointerOf(path: readonly PointerSegment[]): string {
  return path.map((s) => `/${String(s).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

function readable(path: readonly PointerSegment[]): string {
  if (path.length === 0) return "";
  return `${path.map((s) => (typeof s === "number" ? `[${s}]` : s)).join(".").replaceAll(".[", "[")}: `;
}

/** `oneOf` failures repeat each branch's errors; keep the first per location and message. */
function dedupe(errors: ConfigError[]): ConfigError[] {
  const seen = new Set<string>();
  return errors.filter((e) => {
    const k = `${e.pointer}\u0000${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The entries of `access` and `require` that are for certain APIs: for another name, they can say something else. With a format, only those for it. */
export function entriesForApis({ access = [], require = [] }: Pick<ProjectConfig, "access" | "require">, format?: string): { readonly setting: "access" | "require"; readonly entries: readonly string[] }[] {
  return [
    { setting: "access" as const, entries: access.filter((c) => c.apis !== undefined).map((c) => c.name) },
    { setting: "require" as const, entries: require.filter((r) => r.severity !== "off" && (format === undefined || isEntryForGraphql(r) === (format === "graphql")) && (r.only?.apis ?? r.except?.apis) !== undefined).map((r) => r.name) },
  ].filter((e) => e.entries.length > 0);
}

/** What to tell about entries of `require` that fitted no operation, once all APIs of these parts of the config were checked. */
export function idleEntries(parts: readonly ProjectConfig[], rules: readonly Rule[], result: CheckResult): string[] {
  const read = new Map(result.apis.map((a) => [a.api, a.format]));
  const format = (a: ApiConfig) => read.get(a.id) ?? a.format ?? (formatOf(a) === "graphql" ? "graphql" : undefined);
  const apis = parts.flatMap((c) => c.apis.map((a) => { const is = format(a); return { id: a.id, isGraphql: is === undefined ? undefined : is === "graphql" }; }));
  return unusedRequirements(rules, apis).map((name) => `require.${name} in ${(parts[0]?.uri ?? "").replace(/^.*\//, "")} checks nothing: no operation fits it`);
}
