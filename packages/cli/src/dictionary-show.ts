/** What the data dictionary says: all its names, or those that somebody asks for. */
import { problemsWith, visible, type Dictionary, type NamePlace, type NameProblem } from "@apiward/engine";

export interface ShownTerm {
  readonly name: string;
  readonly means?: string;
  readonly types?: readonly string[];
  readonly in?: readonly NamePlace[];
  readonly insteadOf?: readonly string[];
}
export interface Shown {
  readonly terms: readonly ShownTerm[];
  /** Names that were asked for, and can't be used as they are, or not everywhere. */
  readonly problems: readonly (NameProblem & { readonly name: string })[];
}

/** With words: the terms that have one of them in a name or in the meaning. Those with exactly this name come first. */
export function showTerms(dictionary: Dictionary, words: readonly string[], mayDiffer?: Readonly<Record<string, string>>): Shown {
  const problemsOf = problemsWith(dictionary, mayDiffer);
  const wanted = words.map((word) => word.toLowerCase());
  const rank = ({ name, insteadOf, means }: ShownTerm): number => {
    const names = [name, ...(insteadOf ?? [])].map((n) => n.toLowerCase());
    if (wanted.some((word) => names.includes(word))) return 0;
    if (wanted.some((word) => names.some((n) => n.includes(word)))) return 1;
    return wanted.some((word) => means?.toLowerCase().includes(word)) ? 2 : 3;
  };
  const all = [...dictionary.terms.values()].map(({ name, means, types, in: places, insteadOf }): ShownTerm => ({
    name,
    ...(means !== undefined && means.trim() !== "" ? { means: means.trim() } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(places !== undefined ? { in: places } : {}),
    ...(insteadOf.length > 0 ? { insteadOf } : {}),
  }));
  const ranked = all.map((term) => ({ term, rank: words.length === 0 ? 0 : rank(term) })).filter((t) => t.rank < 3);
  return {
    terms: ranked.sort((a, b) => a.rank - b.rank || (a.term.name < b.term.name ? -1 : 1)).map((t) => t.term),
    problems: [...new Set(words)].flatMap((name) => problemsOf(name).map((problem) => ({ name, ...problem }))),
  };
}

export function shownText({ terms, problems }: Shown, path: string, words: readonly string[]): string {
  const lines = terms.flatMap(({ name, means, types, in: places, insteadOf }) => [
    `${name}${types !== undefined ? `  ${types.join(" or ")}` : ""}${places !== undefined ? `  (${places.join(", ")})` : ""}`,
    ...(means !== undefined ? means.split(/\r?\n/).map((line) => `    ${line}`) : []),
    ...(insteadOf !== undefined ? [`    instead of ${insteadOf.join(", ")}`] : []),
  ]);
  const all = [
    ...lines,
    ...(lines.length > 0 ? [""] : []),
    ...problems.map(({ message, in: places }) => `✖ ${message}${places !== undefined ? ` (${places.join(", ")})` : ""}`),
    ...(problems.length > 0 ? [""] : []),
    `${terms.length.toLocaleString("en-US")} ${terms.length === 1 ? "name" : "names"}${words.length > 0 ? " found" : ""} in ${path}`,
  ];
  return `${all.map((l) => visible(l)).join("\n")}\n`;
}
