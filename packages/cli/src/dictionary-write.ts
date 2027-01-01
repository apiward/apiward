/** `apiward dictionary write`: registers the names that the APIs have, for people to correct and to add the meanings. */
import { at, bitsOf, fittingBits, isUnregistered, loadDictionary, parseYaml, plainName, plainTypes, visible, yamlFlow, yamlScalar, type Dictionary, type NamedValue } from "@apiward/engine";
import type { ApiWithNames } from "./names.ts";

const MOST_TEXT = 300;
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
  /** Terms that no API has. */
  readonly unused: readonly string[];
}

interface Entry {
  readonly name: string;
  readonly lines: readonly string[];
  readonly hasMeaning: boolean;
  readonly isContradicted: boolean;
}

/** `before`: the file as it is. Throws if it can't be added to. */
export function writeDictionary(all: readonly ApiWithNames[], mayDiffer: Readonly<Record<string, string>> = {}, before?: { readonly text: string; readonly uri: string; readonly dictionary: Dictionary }): Written {
  const differing = new Set(Object.keys(mayDiffer).map(plainName));
  const byName = new Map<string, { family: string; api: string; value: NamedValue }[]>();
  const isNew = before === undefined ? () => true : isUnregistered(before.dictionary);
  for (const { api, family, names } of all) {
    for (const value of names) {
      if (!isNew(value)) continue;
      const uses = byName.get(value.name);
      if (uses === undefined) byName.set(value.name, [{ api, family, value }]);
      else uses.push({ api, family, value });
    }
  }

  // Properties and parameters can have different spellings, so a name stays if it is right for one of the two
  const spellings = new Map<string, Map<string, Set<string>>>();
  for (const [name, uses] of byName) {
    for (const { family, value } of uses) {
      const key = `${value.in} ${plainName(name)}`;
      const found = spellings.get(key) ?? new Map<string, Set<string>>();
      spellings.set(key, found.set(name, (found.get(name) ?? new Set()).add(family)));
    }
  }
  const kept = new Set<string>();
  const instead = new Map<string, string>();
  for (const [key, found] of spellings) {
    const families = new Set([...found.values()].flatMap((f) => [...f]));
    const [first, ...others] = [...found].sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1)).map(([name]) => name);
    if (first === undefined) continue;
    kept.add(first);
    for (const other of others) {
      if (families.size === 1 || differing.has(key.slice(key.indexOf(" ") + 1))) kept.add(other);
      else instead.set(other, first);
    }
  }

  const entries = [...byName].filter(([name]) => kept.has(name)).sort(([a], [b]) => (a.toLowerCase() < b.toLowerCase() || (a.toLowerCase() === b.toLowerCase() && a < b) ? -1 : 1)).map(([name, uses]) => entryOf(name, uses, differing.has(plainName(name))));
  const has = new Set(all.flatMap((a) => a.names.map((n) => n.name)));
  const result: Written = {
    added: entries.map((e) => e.name),
    withoutMeaning: entries.filter((e) => !e.hasMeaning).length,
    contradicted: entries.filter((e) => e.isContradicted).map((e) => e.name),
    respelled: [...instead].filter(([name]) => !kept.has(name)),
    unused: before === undefined ? [] : [...before.dictionary.terms.keys()].filter((name) => !has.has(name)),
  };
  if (before !== undefined && entries.length === 0) return result;
  return { ...result, text: before === undefined ? `${HEAD}\nterms:${entries.length === 0 ? " {}" : ""}\n${indented(entries, 2)}` : addTo(before, entries) };
}

const indented = (entries: readonly Entry[], spaces: number, end = "\n") => entries.flatMap((e) => e.lines).map((line) => `${" ".repeat(spaces)}${line}${end}`).join("");

function entryOf(name: string, uses: readonly { readonly family: string; readonly api: string; readonly value: NamedValue }[], mayDiffer: boolean): Entry {
  const about = uses.find((u) => u.value.about !== undefined)?.value.about?.replace(/\s+/g, " ").trim();
  const means = about === undefined ? "" : about.length > MOST_TEXT ? `${about.slice(0, MOST_TEXT)}…` : about;
  // What one API does by itself is its own matter, so all its types count together
  const families = new Map<string, { readonly apis: Set<string>; readonly types: Set<string> }>();
  for (const { family, api, value } of uses) {
    if (value.types === undefined || value.types.length === 0) continue;
    const found = families.get(family) ?? { apis: new Set<string>(), types: new Set<string>() };
    families.set(family, found);
    found.apis.add(api);
    for (const type of value.types) found.types.add(type);
  }
  const groups = new Map<string, { readonly types: readonly string[]; readonly apis: string[]; count: number }>();
  for (const { apis, types } of families.values()) {
    const sorted = [...types].filter((t) => t === "string" || !t.startsWith("string (") || !types.has("string")).sort();
    const group = groups.get(sorted.join("\n")) ?? { types: sorted, apis: [], count: 0 };
    groups.set(sorted.join("\n"), group);
    group.apis.push(...apis);
    group.count++;
  }
  const [most, ...others] = [...groups.values()].sort((a, b) => b.count - a.count);
  const against = most === undefined || mayDiffer ? [] : others.filter((o) => (fittingBits(bitsOf(plainTypes(most.types))) & bitsOf(plainTypes(o.types))) === 0);
  return {
    name,
    lines: [
      `${yamlScalar(name)}:`,
      `  means: ${JSON.stringify(means)}`,
      ...(most === undefined || mayDiffer ? [] : [`  schema: ${yamlFlow(schemaOf(most.types))}`]),
      ...against.map((o) => `  # ${plainTypes(o.types).join(" or ")} in ${some(o.apis)}`),
    ],
    hasMeaning: means !== "",
    isContradicted: against.length > 0,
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

/** What people wrote stays as it is, with their comments. */
function addTo({ text, uri, dictionary }: { readonly text: string; readonly uri: string; readonly dictionary: Dictionary }, entries: readonly Entry[]): string {
  const doc = parseYaml(text, uri).doc;
  const terms = doc && at(doc.root, ["terms"]);
  const end = text.includes("\r\n") ? "\r\n" : "\n";
  const last = terms?.kind === "object" ? terms.entries.at(-1) : undefined;
  let out: string | undefined;
  if (terms === undefined) out = `${text}${text === "" || text.endsWith("\n") ? "" : end}terms:${end}${indented(entries, 2, end)}`;
  else if (last !== undefined) {
    const start = last.keyRange.start;
    const indent = start - (text.lastIndexOf("\n", start - 1) + 1);
    const from = text[last.value.range.end - 1] === "\n" ? last.value.range.end - 1 : last.value.range.end;
    const next = text.indexOf("\n", from);
    out = `${next < 0 ? `${text}${end}` : text.slice(0, next + 1)}${indented(entries, indent, end)}${next < 0 ? "" : text.slice(next + 1)}`;
  }
  // Nothing may get lost, whatever the file looks like
  const after = out === undefined ? undefined : loadDictionary(out, uri).dictionary;
  if (out === undefined || after === undefined || after.terms.size !== dictionary.terms.size + entries.length || entries.some((e) => !after.terms.has(e.name))) {
    throw new Error("names can only be added if terms has each name on a line of its own, and not in { }");
  }
  return out;
}

export function writtenText(written: Written, path: string, isThere: boolean): string {
  const { added, withoutMeaning, contradicted, respelled, unused } = written;
  const names = (n: number) => `${n.toLocaleString("en-US")} name${n === 1 ? "" : "s"}`;
  const lines = [
    added.length === 0 && isThere ? `${path} has all names already` : `${isThere ? `Added ${names(added.length)} to` : `Wrote ${names(added.length)} to`} ${path}`,
    ...(withoutMeaning > 0 ? [`· ${names(withoutMeaning)} without a meaning, as no API describes ${withoutMeaning === 1 ? "it" : "them"}: fill in means`] : []),
    ...(contradicted.length > 0 ? [`· ${names(contradicted.length)} with another type in another API, where a comment has the others: ${some(contradicted)}`] : []),
    ...(respelled.length > 0 ? [`· ${names(respelled.length)} left out, as most APIs write ${respelled.length === 1 ? "it" : "them"} in another way: ${some(respelled.map(([name, instead]) => `${name} (${instead})`))}`] : []),
    ...(unused.length > 0 ? [`· ${names(unused.length)} in no API any more: ${some(unused)}`] : []),
  ];
  return `${lines.map((l) => visible(l)).join("\n")}\n`;
}
