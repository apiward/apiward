/** Which operations a setting of the project is for, by their API, path, method and tags. */
import { fingerprint } from "./issue.ts";

/** Each filter that is there has to fit, and one item of its list is enough. */
export interface OperationFilter {
  readonly apis?: readonly string[];
  readonly paths?: readonly string[];
  readonly methods?: readonly string[];
  readonly tags?: readonly string[];
}

export interface FilteredPath<F> {
  /** For people: it can have any length. */
  readonly name: string;
  /** Those that fit the API and the path, in their order. */
  readonly filters: readonly F[];
}

export interface OperationSelector<F> {
  /** Those that fit the API. */
  readonly filters: readonly F[];
  readonly path: (path: string) => FilteredPath<F>;
  /** For a filter that fits the API and the path. */
  readonly fits: (filter: F, method: string, tags: readonly string[]) => boolean;
}

/** For one API. */
export function selectOperations<F extends OperationFilter>(all: readonly F[], api: string): OperationSelector<F> {
  const filters = all.filter((f) => f.apis === undefined || f.apis.some((pattern) => fitsName(pattern, api)));
  const paths = new Map(filters.map((f) => [f, f.paths?.map(segmentsOf)]));
  const methods = new Map(filters.map((f) => [f, f.methods && new Set(f.methods.map((m) => m.toUpperCase()))]));
  const wanted = new Map(filters.map((f) => [f, f.tags && new Set(f.tags)]));
  const known = new Map<readonly string[], ReadonlySet<F>>();
  /** Those that one of the tags fits. Thousands of operations can share a long list. */
  const byTags = (tags: readonly string[]) => {
    const found = known.get(tags) ?? new Set(filters.filter((f) => tags.some((t) => wanted.get(f)?.has(t))));
    known.set(tags, found);
    return found;
  };
  /** Thousands of paths can share an operation with a long name. */
  const upper = new Map<string, string>();
  const upperOf = (method: string) => {
    const found = upper.get(method) ?? method.toUpperCase();
    upper.set(method, found);
    return found;
  };
  // Thousands of operations can have the same long path
  let last: (FilteredPath<F> & { readonly path: string }) | undefined;
  return {
    filters,
    path: (path) => {
      if (last?.path !== path) {
        const segments = segmentsOf(path);
        last = { path, name: path.length > MOST_TEXT ? `${path.slice(0, MOST_TEXT)}… (${fingerprint([path])})` : path, filters: filters.filter((f) => paths.get(f)?.some((p) => wild(p, segments, "**", fitsName)) ?? true) };
      }
      return last;
    },
    fits: (filter, method, tags) => methods.get(filter)?.has(upperOf(method)) !== false && (filter.tags === undefined || byTags(tags).has(filter)),
  };
}

const MOST_TEXT = 200;

/** `/orders/{id}` as `["orders", "{}"]`: parameters can have any name. */
const segmentsOf = (path: string): string[] => path.replace(/^\//, "").split("/").map((s) => s.replace(/\{[^{}]*\}/g, "{}"));
/** `*` stands for any text. */
export const fitsName = (pattern: string, name: string): boolean => wild([...pattern], [...name], "*", (a, b) => a === b);

/** Whether a pattern fits, in which `any` stands for any number of items. Without a way back to an earlier one, so it takes no longer than both lengths multiplied. */
function wild(pattern: readonly string[], items: readonly string[], any: string, same: (pattern: string, item: string) => boolean): boolean {
  let [p, i, last, from] = [0, 0, -1, 0];
  while (i < items.length) {
    if (pattern[p] === any) [last, from] = [p++, i];
    else if (p < pattern.length && same(pattern[p] as string, items[i] as string)) [p, i] = [p + 1, i + 1];
    else if (last >= 0) [p, i] = [last + 1, ++from];
    else return false;
  }
  return pattern.slice(p).every((x) => x === any);
}
