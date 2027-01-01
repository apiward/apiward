/** Reads the file of the data dictionary. */
import { toRegExp } from "../custom/functions.ts";
import type { Dictionary, Fits, Matcher, Setting, Term } from "../dictionary.ts";
import type { NamedValue } from "../api-names.ts";
import { toValue } from "../model.ts";
import { compileSchema, Effort, type CompiledSchema } from "../schema/compile.ts";
import { SELECT_STEPS, surely } from "../schema/match.ts";
import { errorAt, readSettings, type ConfigError } from "./config.ts";
import dictionarySchema from "./dictionary-v1.json" with { type: "json" };

interface RawMatch {
  readonly pattern?: string;
  readonly any?: readonly string[];
  readonly all?: readonly string[];
  readonly except?: readonly string[];
  readonly in?: readonly NamedValue["in"][];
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
}

let validator: CompiledSchema | undefined;

/** Also checks what the file says about itself: that its patterns are valid, and do what its examples say. */
export function loadDictionary(text: string, uri: string): { readonly dictionary?: Dictionary; readonly errors: readonly ConfigError[] } {
  validator ??= compileSchema(dictionarySchema, { dialect: "2020-12", baseUri: dictionarySchema.$id });
  const { doc, errors } = readSettings(text, uri, validator, "dictionary");
  if (doc === undefined) return { errors };
  const raw = toValue(doc.root) as { unregistered?: Setting; terms?: Record<string, RawTerm>; flag?: readonly RawFlag[]; allow?: readonly RawMatch[] };
  const say = (path: readonly (string | number)[], message: string) => void errors.push(errorAt(doc, path, `${path.join(".")}: ${message}`));

  const terms = new Map<string, Term>();
  for (const [name, { schema, extended = "off" }] of Object.entries(raw.terms ?? {})) {
    const types = schema === undefined ? undefined : [schema.type].flat().map((type) => (type === "string" && schema.format !== undefined ? `string (${schema.format})` : type));
    terms.set(name, { name, ...(types !== undefined ? { types } : {}), extended });
  }
  const others = new Map<string, Term>();
  for (const [name, { insteadOf = [] }] of Object.entries(raw.terms ?? {})) {
    insteadOf.forEach((other, i) => {
      const before = others.get(other);
      if (terms.has(other)) say(["terms", name, "insteadOf", i], `${JSON.stringify(other)} is registered itself`);
      else if (before !== undefined) say(["terms", name, "insteadOf", i], `${JSON.stringify(other)} is already another name of ${before.name}`);
      else others.set(other, terms.get(name) as Term);
    });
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
    const fits: Fits = (name, steps) => (ways[0] === "all" ? wanted.every((re) => surely(re, name, steps)) : wanted.some((re) => surely(re, name, steps))) && !except.some((re) => surely(re, name, steps));
    return { fits, ...(match.in !== undefined ? { in: match.in } : {}) };
  };
  const allow = (raw.allow ?? []).flatMap((a, i) => matcher(a, ["allow", i]) ?? []);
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
    return [{ ...found, message: `${f.message}${f.instead !== undefined ? `; use ${f.instead}` : ""}`, severity: f.severity ?? ("error" as const) }];
  });
  return errors.length > 0 ? { errors } : { errors, dictionary: { unregistered: raw.unregistered ?? "error", terms, others, flag, allow } };
}
