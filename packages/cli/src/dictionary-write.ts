/** `apiward dictionary write`: registers the names that the APIs have, for people to correct and to add the meanings. */
import { byText, at, bitsOf, fittingBits, loadDictionary, parseYaml, plainName, plainTypes, statusIn, styleOf, unusedExcepts, USUAL_PLACES, visible, yamlFlow, yamlScalar, type Dictionary, type NamedValue, type NamePlace } from "@apiward/engine";
import type { ApiWithNames } from "./names.ts";

const MOST_TEXT = 300;
/** YAML has a limit for keys. */
const LONGEST_NAME = 500;
const HEAD = `# yaml-language-server: $schema=https://cdn.jsdelivr.net/npm/apiward/schema/dictionary-v1.json
# The names that our APIs use, each with one meaning and one type. Made with "apiward dictionary write",
# which only adds names that are new: change here whatever you like.
# All fields: https://apiward.github.io/apiward/guides/dictionary.html#register-the-names
#
# Your own rules, for example:
# allow:
#   - { pattern: "^is[A-Z]", means: A yes or no }
# flag:
#   - { pattern: "(Str|Obj)$", message: Leave the technical type out of the name }
# What it is for. Headers and cookies only count if they are here:
# in: [property, parameter, header]
# With GraphQL:
# in: [property, parameter, field, argument]
`;

export interface Written {
  /** Undefined if there is nothing to add. */
  readonly text?: string;
  readonly added: readonly string[];
  readonly withoutMeaning: number;
  /** Registered with the type of most APIs, although others contradict it. */
  readonly contradicted: readonly string[];
  /** Left out, as most APIs write them in another way. */
  readonly respelled: readonly (readonly [name: string, instead: string])[];
  /** Left out, as the check reports them with what the file says. */
  readonly reported: readonly string[];
  /** How many names are too long for a dictionary. */
  readonly tooLong: number;
  /** Terms that no API has. */
  readonly unused: readonly string[];
  /** Patterns in `except` that no name needs. */
  readonly unusedExcepts: readonly string[];
}

interface Entry {
  readonly name: string;
  readonly lines: readonly string[];
  readonly hasMeaning: boolean;
  readonly isContradicted: boolean;
}

/** `before`: the file as it is. Throws if it can't be added to. */
export function writeDictionary(all: readonly ApiWithNames[], mayDiffer: Readonly<Record<string, string>> = {}, before?: { readonly text: string; readonly uri: string; readonly dictionary: Dictionary }): Written {
  const differing = new Set(Object.keys(mayDiffer).map((name) => plainName(name)));
  const byName = new Map<string, { family: string; api: string; value: NamedValue }[]>();
  const statusOf: ReturnType<typeof statusIn> = before === undefined ? () => "new" : statusIn(before.dictionary, mayDiffer);
  const places = before?.dictionary.in ?? USUAL_PLACES;
  /** Where the check reports a name, which must go on. */
  const left = new Map<string, Set<NamePlace>>();
  /** Where the APIs have each name, whatever the file says about it. */
  const has = new Map<string, Set<NamePlace>>();
  /** The case of a header doesn't matter, so the first one counts. */
  const headers = new Map<string, string>();
  const tooLong = new Set<string>();
  /** For headers, cookies and GraphQL, where the check doesn't compare spellings with those of other places: names that are registered there and that an API has. */
  const inUse = new Set<string>();
  const headerTerms = new Map([...(before?.dictionary.terms.values() ?? [])].map((term) => [term.name.toLowerCase(), term]));
  const isRegistered = ({ name, in: place }: NamedValue) => {
    const term = place === "header" ? headerTerms.get(name.toLowerCase()) : before?.dictionary.terms.get(name);
    return term !== undefined && (term.in === undefined || term.in.includes(place));
  };
  for (const { api, family, names } of all) {
    for (const found of names) {
      if (!places.includes(found.in)) continue;
      const lower = found.name.toLowerCase();
      if (found.in === "header" && !headers.has(lower)) headers.set(lower, found.name);
      const value = found.in === "header" ? { ...found, name: headers.get(lower) ?? found.name } : found;
      has.set(value.name, (has.get(value.name) ?? new Set()).add(value.in));
      // Patterns do see the case
      const status = statusOf(found);
      if (status === "reported") left.set(value.name, (left.get(value.name) ?? new Set()).add(value.in));
      if (value.name.length > LONGEST_NAME) tooLong.add(value.name);
      if (!USUAL_PLACES.includes(value.in) && isRegistered(value)) inUse.add(`${styleOf(value.in)} ${plainName(value.name)}`);
      if (status !== "new" || value.name.length > LONGEST_NAME) continue;
      const uses = byName.get(value.name);
      if (uses === undefined) byName.set(value.name, [{ api, family, value }]);
      else uses.push({ api, family, value });
    }
  }

  // Another spelling of a registered name goes on being reported, if its own style has the registered one
  for (const [name, uses] of byName) {
    const wrong = uses.filter(({ value }) => !differing.has(plainName(name)) && inUse.has(`${styleOf(value.in)} ${plainName(name)}`));
    if (wrong.length === 0) continue;
    left.set(name, new Set([...(left.get(name) ?? []), ...wrong.map((u) => u.value.in)]));
    const others = uses.filter((u) => !wrong.includes(u));
    if (others.length > 0) byName.set(name, others);
    else byName.delete(name);
  }

  // Properties, parameters, headers and cookies can have different spellings
  const spellings = new Map<string, Map<string, Set<string>>>();
  for (const [name, uses] of byName) {
    for (const { family, value } of uses) {
      const key = `${styleOf(value.in)} ${plainName(name)}`;
      const found = spellings.get(key) ?? new Map<string, Set<string>>();
      spellings.set(key, found.set(name, (found.get(name) ?? new Set()).add(family)));
    }
  }
  /** Where a name is written in another way by most APIs, and how. */
  const instead = new Map<string, Map<string, string>>();
  for (const [key, found] of spellings) {
    const families = new Set([...found.values()].flatMap((f) => [...f]));
    const [style, plain] = [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
    const [first, ...others] = [...found].sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1)).map(([name]) => name);
    if (first === undefined || families.size === 1 || differing.has(plain)) continue;
    for (const other of others) {
      for (const place of has.get(other) ?? []) {
        // The file can forbid the usual spelling here
        if (styleOf(place) === style && statusOf({ name: first, in: place }) !== "reported") instead.set(other, (instead.get(other) ?? new Map()).set(place, first));
      }
    }
  }

  // Without `in`, a name is fine everywhere and has the same type there, so that has to be right
  const terms = [...(before?.dictionary.terms.values() ?? [])];
  const otherNames = new Set(terms.flatMap((term) => term.insteadOf.map((other) => other.toLowerCase())));
  const inAnyCase = new Map<string, Set<string>>();
  for (const name of [...has.keys(), ...terms.map((term) => term.name)]) inAnyCase.set(name.toLowerCase(), (inAnyCase.get(name.toLowerCase()) ?? new Set()).add(name));
  const isAmbiguous = (name: string) => places.includes("header") && (inAnyCase.get(name.toLowerCase())?.size ?? 0) > 1;
  const entries: Entry[] = [];
  const registered = new Set<string>();
  for (const [name, uses] of [...byName].sort(([a], [b]) => (a.toLowerCase() < b.toLowerCase() || (a.toLowerCase() === b.toLowerCase() && a < b) ? -1 : 1))) {
    const right = uses.filter(({ value }) => instead.get(name)?.has(value.in) !== true && left.get(name)?.has(value.in) !== true);
    if (right.length === 0) continue;
    registered.add(name);
    const used = places.filter((place) => right.some((u) => u.value.in === place));
    // An argument often has the name of a field, to filter by it
    const isOnlyGraphql = used.every((place) => styleOf(place) === "graphql");
    const here = isOnlyGraphql ? places.filter((place) => styleOf(place) === "graphql" && (used.includes(place) || has.get(name)?.has(place) !== true)) : used;
    const isClear = isOnlyGraphql ? here.length === places.length && !otherNames.has(name.toLowerCase()) : has.get(name)?.size === here.length && !otherNames.has(name.toLowerCase()) && !isAmbiguous(name) && here.some((place) => USUAL_PLACES.includes(place));
    entries.push(entryOf(name, right, differing.has(plainName(name)), isClear ? undefined : here));
  }
  const inPlaces = (name: string, where: Iterable<string>) => (registered.has(name) || before?.dictionary.terms.has(name) === true ? `${name} as ${[...where].join(" and ")}` : name);
  const result: Written = {
    added: entries.map((e) => e.name),
    withoutMeaning: entries.filter((e) => !e.hasMeaning).length,
    contradicted: entries.filter((e) => e.isContradicted).map((e) => e.name),
    respelled: [...instead].map(([name, by]) => [inPlaces(name, by.keys()), [...new Set(by.values())].join(" or ")] as const),
    reported: [...left].map(([name, where]) => inPlaces(name, where)),
    tooLong: tooLong.size,
    unused: before === undefined ? [] : [...before.dictionary.terms.keys()].filter((name) => !has.has(name) && !headers.has(name.toLowerCase())),
    unusedExcepts: before === undefined ? [] : unusedExcepts(before.dictionary, all.flatMap((a) => a.names)),
  };
  if (before !== undefined && entries.length === 0) return result;
  const text = before === undefined ? `${HEAD}\nterms:${entries.length === 0 ? " {}" : ""}\n${indented(entries, 2)}` : addTo(before, entries);
  // Nothing may get lost, whatever the file looks like
  const after = text === undefined ? undefined : loadDictionary(text, before?.uri ?? "dictionary.yaml").dictionary;
  if (text === undefined || after === undefined || after.terms.size !== (before?.dictionary.terms.size ?? 0) + entries.length || entries.some((e) => !after.terms.has(e.name))) {
    throw new Error(before === undefined ? "the names can't be written as YAML" : "names can only be added if terms has each name on a line of its own, and not in { }");
  }
  return { ...result, text };
}

const indented = (entries: readonly Entry[], spaces: number, end = "\n") => entries.flatMap((e) => e.lines).map((line) => `${" ".repeat(spaces)}${line}${end}`).join("");

function entryOf(name: string, uses: readonly { readonly family: string; readonly api: string; readonly value: NamedValue }[], mayDiffer: boolean, only?: readonly NamePlace[]): Entry {
  const about = uses.find((u) => u.value.about !== undefined)?.value.about?.replace(/\s+/g, " ").trim();
  const means = about === undefined ? "" : about.length > MOST_TEXT ? `${about.slice(0, MOST_TEXT)}…` : about;
  // What one API does by itself is its own matter, so all its types count together
  const families = new Map<string, Set<string>>();
  for (const { family, value } of uses) {
    if (value.types === undefined || value.types.length === 0) continue;
    const found = families.get(family) ?? new Set<string>();
    families.set(family, found);
    for (const type of value.types) found.add(type);
  }
  const groups = new Map<string, { readonly types: readonly string[]; count: number }>();
  for (const types of families.values()) {
    const sorted = [...types].filter((t) => t === "string" || !t.startsWith("string (") || !types.has("string")).sort(byText);
    const group = groups.get(sorted.join("\n")) ?? { types: sorted, count: 0 };
    groups.set(sorted.join("\n"), group);
    group.count++;
  }
  const bits = (types: readonly string[]) => bitsOf(plainTypes(types));
  const fit = (a: readonly string[], b: readonly string[]) => (fittingBits(bits(a)) & bits(b)) !== 0;
  // Types that fit each other count together: a text and one with a format
  const most = [...groups.values()].map((g) => ({ ...g, fitting: [...groups.values()].reduce((n, o) => n + (fit(g.types, o.types) ? o.count : 0), 0) })).sort((a, b) => b.fitting - a.fitting || b.count - a.count)[0];
  // As the check does it: each use by itself
  const against = new Map<string, Set<string>>();
  for (const { api, value: { types = [] } } of most === undefined || mayDiffer ? [] : uses) {
    if (most === undefined || types.length === 0 || fit(most.types, types)) continue;
    const key = plainTypes(types).join(" or ");
    against.set(key, (against.get(key) ?? new Set()).add(api));
  }
  return {
    name,
    lines: [
      `${yamlScalar(name)}:`,
      `  means: ${JSON.stringify(means)}`,
      ...(most === undefined || mayDiffer ? [] : [`  schema: ${yamlFlow(schemaOf(most.types))}`]),
      ...(only === undefined ? [] : [`  in: [${only.join(", ")}]`]),
      ...[...against].map(([types, apis]) => `  # ${types} in ${some([...apis])}`),
    ],
    hasMeaning: means !== "",
    isContradicted: against.size > 0,
  };
}

const MOST_SHOWN = 5;
const some = (names: readonly string[]) => visible(`${names.slice(0, MOST_SHOWN).join(", ")}${names.length > MOST_SHOWN ? ` and ${names.length - MOST_SHOWN} more` : ""}`).replace(/\s+/g, " ");

/** The dictionary has one format for all its texts. */
function schemaOf(types: readonly string[]): { readonly type: string | readonly string[]; readonly format?: string } {
  const formats = types.flatMap((t) => (t.startsWith("string (") ? [t.slice("string (".length, -1)] : []));
  const names = [...new Set(types.map((t) => (t.startsWith("string (") ? "string" : t)))];
  return { type: names.length === 1 ? (names[0] as string) : names, ...(formats.length === 1 ? { format: formats[0] as string } : {}) };
}

/** What people wrote stays as it is, with their comments. Undefined if there is no place for more. */
function addTo({ text, uri }: { readonly text: string; readonly uri: string }, entries: readonly Entry[]): string | undefined {
  const doc = parseYaml(text, uri).doc;
  const terms = doc && at(doc.root, ["terms"]);
  const end = text.includes("\r\n") ? "\r\n" : "\n";
  if (terms === undefined) return `${text}${text === "" || text.endsWith("\n") ? "" : end}terms:${end}${indented(entries, 2, end)}`;
  if (terms.kind !== "object") return undefined;
  const nextLine = (from: number) => text.indexOf("\n", from) + 1 || text.length;
  const last = terms.entries.at(-1);
  if (last === undefined) {
    const { start, end: close } = terms.range;
    const next = nextLine(close);
    return `${text.slice(0, start).trimEnd()}${text.slice(close, next).trimEnd()}${end}${indented(entries, 2, end)}${text.slice(next)}`;
  }
  const start = last.keyRange.start;
  const indent = start - (text.lastIndexOf("\n", start - 1) + 1);
  const close = last.value.range.end;
  let next = nextLine(text[close - 1] === "\n" ? close - 1 : close);
  // Comments below its fields belong to the last one
  while ((/^([ \t]*)#/.exec(text.slice(next, nextLine(next)))?.[1]?.length ?? 0) > indent) next = nextLine(next);
  const head = text.slice(0, next);
  return `${head}${head.endsWith("\n") ? "" : end}${indented(entries, indent, end)}${text.slice(next)}`;
}

export function writtenText(written: Written, path: string, isThere: boolean): string {
  const { added, withoutMeaning, contradicted, respelled, reported, tooLong, unused, unusedExcepts: excepts } = written;
  const names = (n: number) => `${n.toLocaleString("en-US")} name${n === 1 ? "" : "s"}`;
  const lines = [
    added.length === 0 && isThere ? (reported.length + tooLong > 0 ? `Nothing to add to ${path}` : `${path} has all names already`) : `${isThere ? `Added ${names(added.length)} to` : `Wrote ${names(added.length)} to`} ${path}`,
    ...(withoutMeaning > 0 ? [`· ${names(withoutMeaning)} without a meaning, as no API describes ${withoutMeaning === 1 ? "it" : "them"}: fill in means`] : []),
    ...(contradicted.length > 0 ? [`· ${names(contradicted.length)} with another type in another API, where a comment has the others: ${some(contradicted)}`] : []),
    ...(respelled.length > 0 ? [`· ${names(respelled.length)} left out, as most APIs write ${respelled.length === 1 ? "it" : "them"} in another way: ${some(respelled.map(([name, instead]) => `${name} (${instead})`))}`] : []),
    ...(reported.length > 0 ? [`· ${names(reported.length)} left out, as apiward check reports ${reported.length === 1 ? "it" : "them"}: ${some(reported)}`] : []),
    ...(tooLong > 0 ? [`· ${names(tooLong)} left out, with more than ${LONGEST_NAME} characters`] : []),
    ...(unused.length > 0 ? [`· ${names(unused.length)} in no API any more: ${some(unused)}`] : []),
    ...(excepts.length > 0 ? [`· ${excepts.length} pattern${excepts.length === 1 ? "" : "s"} in except that no API needs any more: ${some(excepts)}`] : []),
  ];
  return `${lines.map((l) => visible(l)).join("\n")}\n`;
}
