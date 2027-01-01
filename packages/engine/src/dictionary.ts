/** The data dictionary of a project, and the rule that it makes: names that aren't registered, that the team doesn't want, or that have another type. */
import { PLACES, styleOf, type NamedValue, type NamePlace } from "./api-names.ts";
import type { Meaning } from "./docs.ts";
import type { FormatPack } from "./format.ts";
import { guide } from "./guide.ts";
import { fingerprint, type Severity } from "./issue.ts";
import { at } from "./model.ts";
import { bitsOf, fittingBits, plainName, plainTypes } from "./name-types.ts";
import type { Rule, RuleMeta } from "./rules.ts";
import { Effort } from "./schema/compile.ts";
import { SELECT_STEPS } from "./schema/match.ts";

export type Setting = Severity | "off";

export type Fits = (name: string, steps: Effort) => boolean;
export interface Matcher {
  readonly fits: Fits;
  /** What `except` leaves out, each by itself, as in "flag.0.except.0 (^tmpfs)". */
  readonly excepts?: readonly { readonly name: string; readonly fits: Fits }[];
  /** Examples of names that it is not for. */
  readonly passes?: readonly string[];
  /** Undefined: everywhere. */
  readonly in?: readonly NamePlace[];
}
export interface Term {
  readonly name: string;
  readonly means?: string;
  readonly in?: readonly NamePlace[];
  readonly insteadOf: readonly string[];
  readonly types?: readonly string[];
  readonly extended: Setting;
}
export interface Dictionary {
  /** The places that it is for. */
  readonly in: readonly NamePlace[];
  readonly unregistered: Readonly<Record<NamePlace, Setting>>;
  readonly terms: ReadonlyMap<string, Term>;
  readonly flag: readonly (Matcher & { readonly message: string; readonly severity: Setting })[];
  readonly allow: readonly (Matcher & { readonly means?: string })[];
}

export const DICTIONARY: RuleMeta = {
  id: "apiward/dictionary",
  category: "design",
  severity: "error",
  formats: ["openapi", "graphql"],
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
  /** Only as the dictionary doesn't have it here. */
  readonly isUnregistered?: boolean;
  /** The name is right, and only its type isn't. */
  readonly isRegistered?: boolean;
}

type Use = Pick<NamedValue, "name" | "in" | "types">;
type Check = (value: Use) => Finding | undefined;

/** Says what is wrong with a name. What is registered is always fine, and each name has one problem at most. */
function checker(dictionary: Dictionary, mayDiffer: MayDiffer = {}): Check {
  const steps = new Effort(SELECT_STEPS);
  const differing = new Set(Object.keys(mayDiffer).map(plainName));
  const checks = new Map<NamePlace, Check>();
  return (value) => {
    if (!dictionary.in.includes(value.in)) return undefined;
    let check = checks.get(value.in);
    if (check === undefined) checks.set(value.in, (check = checkerFor(value.in, dictionary, differing, steps)));
    return check(value);
  };
}

/** Only with what the dictionary says for this place. */
function checkerFor(place: NamePlace, dictionary: Dictionary, differing: ReadonlySet<string>, steps: Effort): Check {
  const isHere = ({ in: places }: { readonly in?: readonly NamePlace[] }) => places === undefined || places.includes(place);
  const unregistered = dictionary.unregistered[place];
  const [flag, allow] = [dictionary.flag.filter((f) => f.severity !== "off" && isHere(f)), dictionary.allow.filter(isHere)];
  const terms = new Map([...dictionary.terms].filter(([, term]) => isHere(term)));
  const others = new Map([...terms.values()].flatMap((term) => term.insteadOf.map((other) => [other, term] as const)));
  // The case of a header doesn't matter
  const anyCase = (map: ReadonlyMap<string, Term>) => (place === "header" ? new Map([...map].map(([name, term]) => [name.toLowerCase(), term])) : undefined);
  const [termsAnyCase, othersAnyCase] = [anyCase(terms), anyCase(others)];
  const found = (severity: Setting, message: string): Finding | undefined => (severity === "off" ? undefined : { severity, message });
  // A header is written in another way than a property with the same words, so only names that are meant for headers say how
  const isOfOwnStyle = (place === "header" || place === "cookie") && dictionary.in.some((other) => styleOf(other) !== place);
  const examples = [...terms.values()].filter((term) => !isOfOwnStyle || term.in !== undefined);
  const spelled = new Map(examples.map(({ name }) => [plainName(name), name]));
  // GraphQL can have a name for the same in its own spelling, which the message still compares with the others
  const isOwnSpelling = (near: string) => styleOf(place) === "graphql" && terms.get(near)?.in === undefined;
  const extendable = new Map(examples.filter((t) => t.extended !== "off").map((t) => [wordsOf(t.name).join(" "), t]));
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
  return ({ name, types = [] }) => {
    const shown = cut(name);
    const term = terms.get(name) ?? termsAnyCase?.get(name.toLowerCase());
    if (term !== undefined) {
      const fitting = bits.get(term.name);
      if (fitting === undefined || types.length === 0 || differing.has(plainName(name)) || (fitting & bitsOf(plainTypes(types))) !== 0) return undefined;
      return { severity: "error", isRegistered: true, message: `${shown} is ${types.join(" or ")} here, and ${term.types?.join(" or ")} in the data dictionary` };
    }
    const right = others.get(name) ?? othersAnyCase?.get(name.toLowerCase());
    if (right !== undefined) return found("error", `${shown} is called ${right.name} in the data dictionary`);
    const flagged = flag.find((f) => f.fits(name, steps));
    if (flagged !== undefined) return found(flagged.severity, `${shown}: ${flagged.message}`);
    const extended = within(name);
    if (extended !== undefined) return found(extended.extended, `${shown} adds to ${extended.name}, which is in the data dictionary; use that, or register the longer name`);
    if (unregistered === "off" || allow.some((a) => a.fits(name, steps))) return undefined;
    const elsewhere = dictionary.terms.get(name)?.in;
    if (elsewhere !== undefined) return { severity: unregistered, isUnregistered: true, message: `${shown} is in the data dictionary for ${elsewhere.join(" and ")}, but not for ${place}` };
    const near = spelled.get(plainName(name));
    return { severity: unregistered, isUnregistered: true, message: `${shown} isn't in the data dictionary${near !== undefined ? `, which has ${near}` : ""}`, isNew: near === undefined || isOwnSpelling(near) || differing.has(plainName(name)) };
  };
}

/** Patterns in `except` that leave out none of these names, and none of the examples in `passes`, which would be wrong without them. One that takes too long isn't called unused. */
export function unusedExcepts(dictionary: Dictionary, names: readonly Pick<NamedValue, "name" | "in">[]): string[] {
  const steps = new Effort(SELECT_STEPS);
  return [...dictionary.allow, ...dictionary.flag].flatMap(({ excepts = [], passes = [], in: places = dictionary.in }) => {
    const here = excepts.length === 0 ? [] : [...new Set([...passes, ...names.filter((n) => places.includes(n.in) && dictionary.in.includes(n.in)).map((n) => n.name)])];
    return excepts.flatMap(({ name: pattern, fits }) => {
      try {
        return here.some((name) => fits(name, steps)) ? [] : [pattern];
      } catch {
        return [];
      }
    });
  });
}

/** Says what a name stands for in a place. `name` is the right one, if it is registered under another. */
export function meaningsIn(dictionary: Dictionary): (name: string, place: NamePlace) => Pick<Term, "name" | "means" | "types"> | undefined {
  const steps = new Effort(SELECT_STEPS);
  const isHere = (place: NamePlace) => ({ in: places }: { readonly in?: readonly NamePlace[] }) => places === undefined || places.includes(place);
  const known = new Map<NamePlace, { readonly own: ReadonlyMap<string, Term>; readonly others: ReadonlyMap<string, Term> }>();
  return (name, place) => {
    if (!dictionary.in.includes(place)) return undefined;
    const written = (text: string) => (place === "header" ? text.toLowerCase() : text);
    let here = known.get(place);
    if (here === undefined) {
      const terms = [...dictionary.terms.values()].filter(isHere(place));
      known.set(place, (here = { own: new Map(terms.map((t) => [written(t.name), t])), others: new Map(terms.flatMap((t) => t.insteadOf.map((other) => [written(other), t] as const))) }));
    }
    const own = here.own.get(written(name));
    if (own !== undefined) return { ...own, name };
    const other = here.others.get(written(name));
    if (other !== undefined) return other;
    try {
      const means = dictionary.allow.find((a) => a.means !== undefined && isHere(place)(a) && a.fits(name, steps))?.means;
      return means === undefined ? undefined : { name, means };
    } catch {
      return undefined; // a pattern that takes too long, as the check says
    }
  };
}

/** The meanings of the names that an API has, for its documentation. */
export function meaningsFor(dictionary: Dictionary, names: readonly Pick<NamedValue, "name" | "in">[]): Meaning[] {
  const meaningOf = meaningsIn(dictionary);
  const seen = new Set<string>();
  return names.flatMap(({ name, in: place }): Meaning[] => {
    const key = `${place} ${name}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const means = meaningOf(name, place)?.means?.trim() ?? "";
    return means === "" ? [] : [[place, name, means]];
  });
}

export interface NameProblem {
  readonly message: string;
  /** Only there. Undefined: in all places that the dictionary is for. */
  readonly in?: readonly NamePlace[];
}

/** Says where a new property, parameter or header can't have a name, and why. A registered one has none: its term says where it is for. */
export function problemsWith(dictionary: Dictionary, mayDiffer?: MayDiffer): (name: string) => readonly NameProblem[] {
  const check = checker(dictionary, mayDiffer);
  return (name) => {
    if (dictionary.terms.has(name)) return [];
    const found = new Map<string, NamePlace[]>();
    for (const place of dictionary.in) {
      let message: string | undefined;
      try {
        message = check({ name, in: place })?.message;
      } catch (err) {
        message = `${cut(name)}: ${(err as Error).message}`;
      }
      if (message !== undefined) found.set(message, [...(found.get(message) ?? []), place]);
    }
    return [...found].map(([message, places]) => ({ message, ...(places.length < dictionary.in.length ? { in: places } : {}) }));
  };
}

/** What `dictionary write` has to know about a use of a name: it is still to be registered, it is registered or needn't be, or the check reports it and has to go on doing so. */
export function statusIn(dictionary: Dictionary, mayDiffer?: MayDiffer): (value: Use) => "new" | "fine" | "reported" {
  // Who turns it off for some places only wants the patterns and types there
  const isOff = dictionary.in.every((place) => dictionary.unregistered[place] === "off") ? () => false : (place: NamePlace) => dictionary.unregistered[place] === "off";
  const check = checker({ ...dictionary, unregistered: everywhere("error") }, mayDiffer);
  return (value) => {
    const found = check(value);
    if (found?.isUnregistered === true && isOff(value.in)) return "fine";
    return found === undefined || found.isRegistered === true ? "fine" : found.isNew === true ? "new" : "reported";
  };
}

export const everywhere = (setting: Setting): Record<NamePlace, Setting> => Object.fromEntries(PLACES.map((place) => [place, setting])) as Record<NamePlace, Setting>;

/** Each place is reported, so that a waiver for one isn't one for the others, and a baseline still fits when one of them goes. */
export function dictionaryRule(dictionary: Dictionary, packs: readonly Pick<FormatPack, "id" | "names">[], mayDiffer?: MayDiffer): Rule {
  return {
    meta: dictionary.in.some((place) => styleOf(place) === "graphql") ? DICTIONARY : { ...DICTIONARY, formats: ["openapi"] },
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { graph } = ctx;
        const check = checker(dictionary, mayDiffer);
        let left = MOST_REPORTED;
        const more = new Map<Severity, number>();
        for (const value of packs.find((p) => p.id === ctx.api.format)?.names?.(graph, ctx.api.version).names ?? []) {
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
            // A parameter is an item of a list, and the others have their names as keys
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
