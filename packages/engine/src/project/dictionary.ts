/** Reads the file of the data dictionary. */
import { toRegExp } from "../custom/functions.ts";
import { PLACES, styleOf, USUAL_PLACES, type NamePlace } from "../api-names.ts";
import { everywhere, type Dictionary, type Fits, type Matcher, type Setting, type Term } from "../dictionary.ts";
import { toValue } from "../model.ts";
import { compileSchema, Effort, type CompiledSchema } from "../schema/compile.ts";
import { SELECT_STEPS, surely } from "../schema/match.ts";
import { errorAt, readSettings, type ConfigError } from "./config.ts";
import dictionarySchema from "./dictionary-v1.json" with { type: "json" };

/** `parameter` is short for those in queries, paths and forms. */
type RawPlace = NamePlace | "parameter";
interface RawMatch {
  readonly pattern?: string;
  readonly any?: readonly string[];
  readonly all?: readonly string[];
  readonly except?: readonly string[];
  readonly in?: readonly RawPlace[];
}
interface RawAllow extends RawMatch {
  readonly means?: string;
}
interface RawFlag extends RawMatch {
  readonly message: string;
  readonly severity?: Setting;
  readonly instead?: string;
  readonly flags?: readonly string[];
  readonly passes?: readonly string[];
}
interface RawTerm {
  readonly means?: string;
  readonly schema?: { readonly type: string | readonly string[]; readonly format?: string };
  readonly insteadOf?: readonly string[];
  readonly extended?: Setting;
  readonly in?: readonly RawPlace[];
}

const placesOf = (raw: RawPlace): readonly NamePlace[] => (raw === "parameter" ? PLACES.filter((place) => styleOf(place) === raw) : [raw]);

let validator: CompiledSchema | undefined;

/** Also checks what the file says about itself: that its patterns are valid, and do what its examples say. */
export function loadDictionary(text: string, uri: string): { readonly dictionary?: Dictionary; readonly errors: readonly ConfigError[] } {
  validator ??= compileSchema(dictionarySchema, { dialect: "2020-12", baseUri: dictionarySchema.$id });
  const { doc, errors } = readSettings(text, uri, validator, "dictionary");
  if (doc === undefined) return { errors };
  const raw = toValue(doc.root) as { in?: readonly RawPlace[]; unregistered?: Setting | Partial<Record<RawPlace, Setting>>; terms?: Record<string, RawTerm>; flag?: readonly RawFlag[]; allow?: readonly RawAllow[] };
  const say = (path: readonly (string | number)[], message: string) => void errors.push(errorAt(doc, path, `${path.join(".")}: ${message}`));

  const places = raw.in === undefined ? USUAL_PLACES : [...new Set(raw.in.flatMap(placesOf))];
  /** Something for a place that isn't looked at would do nothing. */
  const isLookedAt = (place: RawPlace, path: readonly (string | number)[]) => {
    if (!placesOf(place).some((p) => places.includes(p))) say(path, `the dictionary isn't for ${place}: add it to ${raw.in === undefined ? `in, as in: [property, parameter, ${place}]` : "in at the top"}`);
  };
  const placesIn = (list: readonly RawPlace[] | undefined, path: readonly (string | number)[]): { in?: readonly NamePlace[] } => {
    list?.forEach((place, i) => isLookedAt(place, [...path, "in", i]));
    return list === undefined ? {} : { in: [...new Set(list.flatMap(placesOf))] };
  };
  const unregistered = everywhere(typeof raw.unregistered === "string" ? raw.unregistered : "error");
  if (typeof raw.unregistered === "object") {
    // What is said for one of them counts more than the short form
    for (const [key, setting] of Object.entries(raw.unregistered).sort(([a], [b]) => Number(b === "parameter") - Number(a === "parameter"))) {
      isLookedAt(key as RawPlace, ["unregistered", key]);
      for (const place of placesOf(key as RawPlace)) unregistered[place] = setting;
    }
  }

  const terms = new Map<string, Term>();
  for (const [name, { means, schema, insteadOf = [], extended = "off", in: list }] of Object.entries(raw.terms ?? {})) {
    const types = schema === undefined ? undefined : [schema.type].flat().map((type) => (type === "string" && schema.format !== undefined ? `string (${schema.format})` : type));
    terms.set(name, { name, ...(means !== undefined ? { means } : {}), ...placesIn(list, ["terms", name]), ...(types !== undefined ? { types } : {}), insteadOf, extended });
  }
  // Each name can only mean one thing in each place, and the case of a header doesn't matter
  const taken = new Map<string, { readonly term: Term; readonly name: string }>();
  const take = (name: string, term: Term, problem: (by: { readonly term: Term; readonly name: string }) => void) => {
    let own: { readonly term: Term; readonly name: string } | undefined;
    let isOfUse = false;
    for (const place of term.in ?? places) {
      const key = `${place} ${place === "header" ? name.toLowerCase() : name}`;
      const by = taken.get(key);
      if (by !== undefined && by.term !== term) return problem(by);
      own ??= by;
      if (by !== undefined) continue;
      taken.set(key, { term, name });
      isOfUse = true;
    }
    // Another case of a term says nothing for headers, but it can for properties
    if (!isOfUse && own !== undefined) problem(own);
  };
  for (const term of terms.values()) take(term.name, term, (by) => say(["terms", term.name], `it is the same header as ${by.name}: say with in where each of them counts`));
  for (const term of terms.values()) {
    term.insteadOf.forEach((other, i) =>
      take(other, term, (by) => say(["terms", term.name, "insteadOf", i], by.name !== by.term.name ? `${JSON.stringify(other)} is already another name of ${by.term.name}` : by.name === other ? `${JSON.stringify(other)} is registered itself` : `${JSON.stringify(other)} is the same header as ${by.name}`)),
    );
  }

  const matcher = (match: RawMatch, path: readonly (string | number)[]): Matcher | undefined => {
    const ways = (["pattern", "any", "all"] as const).filter((key) => match[key] !== undefined);
    if (ways.length !== 1) return say(path, `it needs ${ways.length === 0 ? "" : "only "}one of pattern, any and all`);
    const compile = (key: "pattern" | "any" | "all" | "except"): readonly RegExp[] => {
      const list = [match[key] ?? []].flat();
      return list.flatMap((source, i) => {
        const re = toRegExp(source, key);
        if (typeof re !== "string") return [re];
        say(key === "pattern" ? [...path, key] : [...path, key, i], re);
        return [];
      });
    };
    const [wanted, except] = [compile(ways[0] as "pattern" | "any" | "all"), compile("except")];
    const isWanted: Fits = (name, steps) => (ways[0] === "all" ? wanted.every((re) => surely(re, name, steps)) : wanted.some((re) => surely(re, name, steps)));
    const fits: Fits = (name, steps) => isWanted(name, steps) && !except.some((re) => surely(re, name, steps));
    const excepts = except.map((re, i) => ({ name: `${[...path, "except", i].join(".")} (${match.except?.[i] ?? re.source})`, fits: (name: string, steps: Effort) => isWanted(name, steps) && surely(re, name, steps) }));
    return { fits, ...(excepts.length > 0 ? { excepts } : {}), ...placesIn(match.in, path) };
  };
  const allow = (raw.allow ?? []).flatMap((a, i) => {
    const found = matcher(a, ["allow", i]);
    return found === undefined ? [] : [{ ...found, ...(a.means !== undefined ? { means: a.means } : {}) }];
  });
  const flag = (raw.flag ?? []).flatMap((f, i) => {
    const found = matcher(f, ["flag", i]);
    if (f.instead !== undefined && !terms.has(f.instead)) say(["flag", i, "instead"], `${JSON.stringify(f.instead)} isn't registered in terms`);
    if (found === undefined || errors.length > 0) return [];
    const steps = new Effort(SELECT_STEPS);
    for (const [key, wanted] of [["flags", true], ["passes", false]] as const) {
      f[key]?.forEach((name, n) => {
        try {
          if (found.fits(name, steps) !== wanted) say(["flag", i, key, n], `${JSON.stringify(name)} ${wanted ? "isn't reported" : "is reported"}`);
        } catch (err) {
          say(["flag", i, key, n], (err as Error).message);
        }
      });
    }
    return [{ ...found, ...(f.passes !== undefined ? { passes: f.passes } : {}), message: `${f.message}${f.instead !== undefined ? `; use ${f.instead}` : ""}`, severity: f.severity ?? ("error" as const) }];
  });
  return errors.length > 0 ? { errors } : { errors, dictionary: { in: places, unregistered, terms, flag, allow } };
}
