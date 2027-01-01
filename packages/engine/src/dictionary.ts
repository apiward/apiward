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

/** Names that may differ between APIs, with the reasons: their types aren't checked. */
type MayDiffer = Readonly<Record<string, string>>;

interface Finding {
  readonly message: string;
  readonly severity: Severity;
  /** Nothing is known about the name, also not in another spelling, unless that is allowed. */
  readonly isNew?: boolean;
}

/** Says what is wrong with a name. What is registered is always fine, and each name has one problem at most. */
function checker({ unregistered, terms, others, flag, allow }: Dictionary, mayDiffer: MayDiffer = {}): (value: NamedValue) => Finding | undefined {
  const steps = new Effort(SELECT_STEPS);
  const differing = new Set(Object.keys(mayDiffer).map(plainName));
  const found = (severity: Setting, message: string): Finding | undefined => (severity === "off" ? undefined : { severity, message });
  const spelled = new Map([...terms.keys()].map((name) => [plainName(name), name]));
  const extendable = new Map([...terms.values()].filter((t) => t.extended !== "off").map((t) => [wordsOf(t.name).join(" "), t]));
  const longest = [...extendable.keys()].reduce((most, words) => Math.max(most, words.split(" ").length), 0);
  const bits = new Map([...terms.values()].flatMap((t) => (t.types === undefined ? [] : [[t.name, fittingBits(bitsOf(plainTypes(t.types)))] as const])));
  /** The longest term that is in a longer name. */
  const within = (name: string): Term | undefined => {
    if (longest === 0) return undefined;
    const words = wordsOf(name);
    for (let length = Math.min(longest, words.length); length > 0; length--) {
      for (let i = 0; i + length <= words.length; i++) {
        const part = words.slice(i, i + length).join(" ");
        // The same words are another spelling, and only the plural adds something to them
        const term = (length < words.length ? extendable.get(part) : undefined) ?? (part.endsWith("s") ? extendable.get(part.slice(0, -1)) : undefined);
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
      if (fitting === undefined || types.length === 0 || differing.has(plainName(name)) || (fitting & bitsOf(plainTypes(types))) !== 0) return undefined;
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
    return { severity: unregistered, message: `${shown} isn't in the data dictionary${near !== undefined ? `, which has ${near}` : ""}`, isNew: near === undefined || differing.has(plainName(name)) };
  };
}

/** What `dictionary write` has to know about a use of a name: it is still to be registered, it is fine, or the check reports it and has to go on doing so. */
export function statusIn(dictionary: Dictionary, mayDiffer?: MayDiffer): (value: NamedValue) => "new" | "fine" | "reported" {
  const check = checker({ ...dictionary, unregistered: "error" }, mayDiffer);
  return (value) => {
    const found = check(value);
    return found === undefined ? "fine" : found.isNew === true ? "new" : "reported";
  };
}

/** Each place is reported, so that a waiver for one isn't one for the others, and a baseline still fits when one of them goes. */
export function dictionaryRule(dictionary: Dictionary, read: FormatPack["names"], mayDiffer?: MayDiffer): Rule {
  return {
    meta: DICTIONARY,
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { graph } = ctx;
        const check = checker(dictionary, mayDiffer);
        let left = MOST_REPORTED;
        const more = new Map<Severity, number>();
        for (const value of read?.(graph, ctx.api.version).names ?? []) {
          const finding = check(value);
          if (finding === undefined) continue;
          const { message, severity } = finding;
          for (let i = 0; i < value.count; i++) {
            if (left <= 0) {
              more.set(severity, (more.get(severity) ?? 0) + value.count - i);
              break;
            }
            const { uri, path } = value.place(i);
            left -= path.reduce((n: number, key) => n + String(key).length, message.length);
            const doc = graph.documents.get(uri);
            // A parameter is an item of a list
            const last = path.at(-1);
            const [start, key] = typeof last === "string" ? [path.slice(0, -1), last] : [path, undefined];
            const node = doc && at(doc.root, start);
            if (doc !== undefined && node !== undefined) ctx.reportAt(doc, start, node, message, key, undefined, undefined, severity);
          }
        }
        for (const [severity, n] of more) if (graph.entry !== undefined) ctx.reportAt(graph.entry, [], graph.entry.root, `The data dictionary finds ${n.toLocaleString("en-US")} more problems (${severity}) than can be listed`, undefined, undefined, undefined, severity);
      },
    }),
  };
}

/** `customerIDsName` and `customer_ids_name` as `customer`, `ids` and `name`. */
const wordsOf = (name: string): string[] => (name.match(/\p{Lu}{2,}s(?!\p{Ll})|\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{N}+|[^\p{Lu}\p{Ll}\P{L}]+/gu) ?? []).map((word) => word.toLowerCase());

const MOST_TEXT = 200;
/** Characters. Each place can have a long pointer, and there can be thousands of places. */
const MOST_REPORTED = 5_000_000;
const cut = (name: string) => (name.length > MOST_TEXT ? `${name.slice(0, MOST_TEXT)}… (${fingerprint([name])})` : name);
