/** `access` in `.apiward.yaml` as a rule: which operations may be public, and what the others have to ask for. */
import type { AccessRequirement, AccessWay } from "./access.ts";
import type { FormatPack } from "./format.ts";
import { fingerprint } from "./issue.ts";
import { at, getEntry, type PointerSegment } from "./model.ts";
import type { Rule, RuleMeta } from "./rules.ts";

/** One of these ways, as in the `security` of OpenAPI: schemes with their scopes, all of them together. */
type Way = Readonly<Record<string, readonly string[]>>;

/** Operations that have to fulfil the same. Each filter that is there has to fit. */
export interface AccessClass {
  readonly name: string;
  readonly apis?: readonly string[];
  readonly paths?: readonly string[];
  readonly methods?: readonly string[];
  readonly tags?: readonly string[];
  /** `nothing`: it may be public. */
  readonly needs: "nothing" | "credentials" | readonly Way[];
}

export const ACCESS_POLICY: RuleMeta = {
  id: "apiward/access-policy",
  category: "security",
  severity: "error",
  formats: ["openapi"],
  why: "An operation that asks for less than it should is open to people who shouldn't use it. In a review that is easy to miss, because it can come from the default of the whole API.",
  howToFix: "Give the operation the security that its class needs. If what it has is intended, change access in .apiward.yaml, so that the decision is seen in a review.",
  docs: "https://github.com/rahuljhs/apiward/blob/main/docs/access.md#say-what-is-intended",
};

export function accessPolicy(classes: readonly AccessClass[], read: FormatPack["access"]): Rule {
  const all = classes.map((c) => ({ ...c, paths: c.paths?.map(segmentsOf), methods: c.methods && new Set(c.methods.map((m) => m.toUpperCase())), tags: c.tags && new Set(c.tags) }));
  return {
    meta: ACCESS_POLICY,
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { graph } = ctx;
        const mine = all.filter((c) => c.apis === undefined || c.apis.some((pattern) => fitsName(pattern, ctx.api.id)));
        // A place without operations below it: a waiver for it must not be one for them
        const whole = [getEntry(graph.entry?.root, "swagger") === undefined ? "openapi" : "swagger"];
        let left = MOST_REPORTED;
        let more = 0;
        const report = (uri: string, pointer: readonly PointerSegment[], message: string) => {
          if (left > 0) left -= message.length + pointer.reduce((n: number, s) => n + String(s).length, 0);
          if (left <= 0) return void more++;
          add(uri, pointer, message);
        };
        const add = (uri: string, pointer: readonly PointerSegment[], message: string) => {
          const doc = graph.documents.get(uri) ?? graph.entry;
          const node = doc && at(doc.root, pointer.slice(0, -1));
          if (doc === undefined) return;
          if (node === undefined || pointer.length === 0) ctx.reportAt(doc, [], doc.root, message);
          else ctx.reportAt(doc, pointer.slice(0, -1), node, message, String(pointer.at(-1)));
        };
        const known = new Map<readonly string[], ReadonlySet<AccessClass["name"]>>();
        /** The classes that one of the tags fits. Thousands of operations can share a long list. */
        const byTags = (tags: readonly string[]) => {
          const found = known.get(tags) ?? new Set(mine.filter((c) => c.tags !== undefined && tags.some((t) => c.tags?.has(t))).map((c) => c.name));
          known.set(tags, found);
          return found;
        };
        // Thousands of operations can have the same long path
        let last: { readonly path: string; readonly name: string; readonly classes: typeof mine } | undefined;
        const placeOf = (path: string) => {
          if (last?.path !== path) {
            const segments = segmentsOf(path);
            last = { path, name: path.length > MOST_TEXT ? `${cut(path)} (${fingerprint([path])})` : path, classes: mine.filter((c) => c.paths === undefined || c.paths.some((p) => wild(p, segments, "**", fitsName))) };
          }
          return last;
        };
        const problems = new Map<string, string | undefined>(); // thousands of operations can have the same long requirement
        read?.(graph, ctx.api.version, {
          operation({ method, path, requirement }, required, place) {
            const { name, classes } = placeOf(path);
            // Several paths can share an operation, and what one of them may do the other may not
            const [root, own] = place.pointer;
            const isShared = place.uri !== graph.entry?.uri || root !== "paths" || own !== path;
            const [uri, pointer] = isShared ? [graph.entry?.uri ?? "", ["paths", path]] : [place.uri, place.pointer];
            const found = classes.find((c) => (c.methods === undefined || c.methods.has(method.toUpperCase())) && (c.tags === undefined || byTags(place.tags).has(c.name)));
            if (found === undefined) return report(uri, pointer, `${method} ${name} fits no class of the access policy`);
            const key = `${requirement} ${found.name}`;
            if (!problems.has(key)) problems.set(key, problemOf(found.needs, required));
            const problem = problems.get(key);
            if (problem !== undefined) report(uri, pointer, `${method} ${name} is "${found.name}" in the access policy, which needs ${needsText(found.needs)}, but ${problem}`);
          },
          unlisted: (problem, path, methods) => {
            // It doesn't matter what they ask for if each class that they can be in lets them be public
            const mayBePublic = (method?: string): boolean => {
              for (const c of path === undefined ? mine : placeOf(path).classes) {
                if (method !== undefined && c.methods?.has(method.toUpperCase()) === false) continue;
                if (c.needs !== "nothing") return false;
                const isSure = (c.methods === undefined || method !== undefined) && (c.paths === undefined || path !== undefined) && c.tags === undefined;
                if (isSure) return true;
              }
              return false;
            };
            if ((methods ?? [undefined]).every((m) => mayBePublic(m))) return;
            report(graph.entry?.uri ?? "", path === undefined ? whole : ["paths", path], `The access policy can't be checked everywhere: ${problem}`);
          },
        });
        // The number makes it another problem for a baseline once there are others
        if (more > 0) add(graph.entry?.uri ?? "", whole, `The access policy has ${more.toLocaleString("en-US")} more problems than can be listed`);
      },
    }),
  };
}

function problemOf(needs: AccessClass["needs"], { access, ways }: AccessRequirement): string | undefined {
  if (needs === "nothing") return undefined;
  if (access === "public") return "it is public";
  if (access === "unsaid") return "the contract says nothing about its security";
  if (access === "optional") return "it also works without credentials";
  if (needs === "credentials") return undefined;
  // Whoever calls it can choose the way, so each of them has to be good enough
  const weak = [...new Set(ways.filter((way) => !needs.some((need) => fulfils(way, need))).map((way) => wayText(way.map(({ scheme, scopes }) => [scheme, scopes]))))].sort();
  // All of them, as a baseline that accepts one mustn't accept the next one too
  const text = weak.join(", or ");
  return weak.length === 0 ? undefined : `${cut(text)}${text.length > MOST_TEXT ? ` (${weak.length} in all, ${fingerprint([text])})` : ""} is enough`;
}

const fulfils = (way: AccessWay, need: Way): boolean =>
  Object.entries(need).every(([name, scopes]) => {
    // It can be there twice, by its name and by its address
    const has = way.filter((w) => w.scheme === name);
    const names = new Set(has.flatMap((w) => w.scopes));
    return has.length > 0 && scopes.every((s) => names.has(s));
  });

const MOST_TEXT = 200;
/** Characters. Each place can have a long pointer, and there can be thousands of places. */
const MOST_REPORTED = 5_000_000;
const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}…` : text);
const wayText = (way: readonly (readonly [string, readonly string[]])[]) => way.map(([name, scopes]) => (scopes.length > 0 ? `${name} (${[...scopes].sort().join(", ")})` : name)).sort().join(" and ");
const needsText = (needs: AccessClass["needs"]) => (typeof needs === "string" ? needs : cut(needs.map((n) => wayText(Object.entries(n))).join(", or ")));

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
