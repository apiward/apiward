/** `access` in `.apiward.yaml` as a rule: which operations may be public, and what the others have to ask for. */
import type { AccessRequirement, AccessWay } from "./access.ts";
import type { FormatPack } from "./format.ts";
import { fingerprint } from "./issue.ts";
import { at, type PointerSegment } from "./model.ts";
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
        const report = (uri: string, pointer: readonly PointerSegment[], message: string) => {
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
        const problems = new Map<string, string | undefined>(); // thousands of operations can have the same long requirement
        read?.(graph, ctx.api.version, {
          operation({ method, path, requirement }, required, place) {
            const segments = segmentsOf(path);
            const found = mine.find((c) => (c.methods === undefined || c.methods.has(method.toUpperCase())) && (c.paths === undefined || c.paths.some((p) => wild(p, segments, "**", fitsName))) && (c.tags === undefined || byTags(place.tags).has(c.name)));
            if (found === undefined) return report(place.uri, place.pointer, `${method} ${path} fits no class of the access policy`);
            const key = `${requirement} ${found.name}`;
            if (!problems.has(key)) problems.set(key, problemOf(found.needs, required));
            const problem = problems.get(key);
            if (problem !== undefined) report(place.uri, place.pointer, `${method} ${path} is "${found.name}" in the access policy, which needs ${needsText(found.needs)}, but ${problem}`);
          },
          unlisted: (problem, path, methods) => {
            // It doesn't matter what they ask for if each class that they can be in lets them be public
            const segments = path === undefined ? undefined : segmentsOf(path);
            const mayBePublic = (method?: string): boolean => {
              for (const c of mine) {
                if (method !== undefined && c.methods?.has(method.toUpperCase()) === false) continue;
                if (segments !== undefined && c.paths?.some((p) => wild(p, segments, "**", fitsName)) === false) continue;
                if (c.needs !== "nothing") return false;
                const isSure = (c.methods === undefined || method !== undefined) && (c.paths === undefined || segments !== undefined) && c.tags === undefined;
                if (isSure) return true;
              }
              return false;
            };
            if ((methods ?? [undefined]).every((m) => mayBePublic(m))) return;
            report(graph.entry?.uri ?? "", ["paths"], `The access policy can't be checked everywhere: ${problem}`);
          },
        });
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
    const has = way.find((w) => w.scheme === name);
    const names = new Set(has?.scopes);
    return has !== undefined && scopes.every((s) => names.has(s));
  });

const MOST_TEXT = 200;
const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}…` : text);
const wayText = (way: readonly (readonly [string, readonly string[]])[]) => way.map(([name, scopes]) => (scopes.length > 0 ? `${name} (${scopes.join(", ")})` : name)).join(" and ");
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
