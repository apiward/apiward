/** The data dictionary of a project, and the rule that it makes: names that aren't registered, that the team doesn't want, or that have another type. */
import type { NamedValue } from "./api-names.ts";
import type { FormatPack } from "./format.ts";
import { guide } from "./guide.ts";
import { fingerprint, type Severity } from "./issue.ts";
import { at } from "./model.ts";
import { bitsOf, fittingBits, plainName, plainTypes } from "./name-types.ts";
import type { Rule, RuleMeta } from "./rules.ts";
import { Effort } from "./schema/compile.ts";
import { SELECT_STEPS } from "./schema/match.ts";

export type Setting = Severity | "off";
type Kind = NamedValue["in"];

export type Fits = (name: string, steps: Effort) => boolean;
export interface Matcher {
  readonly fits: Fits;
  readonly in?: readonly Kind[];
}
export interface Term {
  readonly name: string;
  readonly types?: readonly string[];
  readonly extended: Setting;
}
export interface Dictionary {
  readonly unregistered: Setting;
  readonly terms: ReadonlyMap<string, Term>;
  /** Other names of terms. */
  readonly others: ReadonlyMap<string, Term>;
  readonly flag: readonly (Matcher & { readonly message: string; readonly severity: Setting })[];
  readonly allow: readonly Matcher[];
}

export const DICTIONARY: RuleMeta = {
  id: "apiward/dictionary",
  category: "design",
  severity: "error",
  formats: ["openapi"],
  why: "When each API has its own name or type for the same thing, everybody who uses several of them has to translate, and mixes them up.",
  howToFix: "Use the name and the type of the data dictionary. If this is something new, register it there with its meaning, so that other APIs can use it too.",
  docs: guide("dictionary", "register-the-names"),
};

interface Finding {
  readonly message: string;
  readonly severity: Severity;
}

/** Says what is wrong with a name. What is registered is always fine, and each name has one problem at most. */
function checker({ unregistered, terms, others, flag, allow }: Dictionary): (value: NamedValue) => Finding | undefined {
  const steps = new Effort(SELECT_STEPS);
  const found = (severity: Setting, message: string): Finding | undefined => (severity === "off" ? undefined : { severity, message });
  const spelled = new Map([...terms.keys()].map((name) => [plainName(name), name]));
  const extendable = new Map([...terms.values()].filter((t) => t.extended !== "off").map((t) => [wordsOf(t.name).join(" "), t]));
  const longest = [...extendable.keys()].reduce((most, words) => Math.max(most, words.split(" ").length), 0);
  const bits = new Map([...terms.values()].flatMap((t) => (t.types === undefined ? [] : [[t.name, fittingBits(bitsOf(plainTypes(t.types)))] as const])));
  /** The longest term that is in a name with more words. */
  const within = (name: string): Term | undefined => {
    if (longest === 0) return undefined;
    const words = wordsOf(name);
    for (let length = Math.min(longest, words.length - 1); length > 0; length--) {
      for (let i = 0; i + length <= words.length; i++) {
        const term = extendable.get(words.slice(i, i + length).join(" "));
        if (term !== undefined) return term;
      }
    }
    return undefined;
  };
  return ({ name, in: where, types = [] }) => {
    const shown = cut(name);
    const term = terms.get(name);
    if (term !== undefined) {
      const fitting = bits.get(name);
      if (fitting === undefined || types.length === 0 || (fitting & bitsOf(plainTypes(types))) !== 0) return undefined;
      return found("error", `${shown} is ${types.join(" or ")} here, and ${term.types?.join(" or ")} in the data dictionary`);
    }
    const right = others.get(name);
    if (right !== undefined) return found("error", `${shown} is called ${right.name} in the data dictionary`);
    const here = (m: Matcher) => (m.in === undefined || m.in.includes(where)) && m.fits(name, steps);
    const flagged = flag.find((f) => f.severity !== "off" && here(f));
    if (flagged !== undefined) return found(flagged.severity, `${shown}: ${flagged.message}`);
    const extended = within(name);
    if (extended !== undefined) return found(extended.extended, `${shown} adds to ${extended.name}, which is in the data dictionary; use that, or register the longer name`);
    if (unregistered === "off" || allow.some(here)) return undefined;
    const near = spelled.get(plainName(name));
    return found(unregistered, `${shown} isn't in the data dictionary${near !== undefined ? `, which has ${near}` : ""}`);
  };
}

/** A name is reported once, where it is first. */
export function dictionaryRule(dictionary: Dictionary, read: FormatPack["names"]): Rule {
  return {
    meta: DICTIONARY,
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { graph } = ctx;
        const check = checker(dictionary);
        const told = new Set<string>();
        let left = MOST_REPORTED;
        let more = 0;
        for (const value of read?.(graph, ctx.api.version).names ?? []) {
          const finding = check(value);
          if (finding === undefined || told.has(finding.message)) continue;
          told.add(finding.message);
          const { uri, path } = value.place();
          left -= path.reduce((n: number, key) => n + String(key).length, finding.message.length);
          const doc = graph.documents.get(uri);
          // A parameter is an item of a list
          const last = path.at(-1);
          const [start, key] = typeof last === "string" ? [path.slice(0, -1), last] : [path, undefined];
          const node = doc && at(doc.root, start);
          if (left <= 0) more++;
          else if (doc !== undefined && node !== undefined) ctx.reportAt(doc, start, node, finding.message, key, undefined, undefined, finding.severity);
        }
        if (more > 0 && graph.entry !== undefined) ctx.reportAt(graph.entry, [], graph.entry.root, `The data dictionary finds ${more.toLocaleString("en-US")} more problems than can be listed`);
      },
    }),
  };
}

/** `customerIDName` and `customer_id_name` as `customer`, `id` and `name`. */
const wordsOf = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");

const MOST_TEXT = 200;
/** Characters. Each place can have a long pointer, and there can be thousands of places. */
const MOST_REPORTED = 5_000_000;
const cut = (name: string) => (name.length > MOST_TEXT ? `${name.slice(0, MOST_TEXT)}… (${fingerprint([name])})` : name);
