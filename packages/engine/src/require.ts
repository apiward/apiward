/** `require` in `.apiward.yaml` as a rule: what each operation has to have, such as a header or a field of the team. */
import type { FormatPack } from "./format.ts";
import { guide } from "./guide.ts";
import { fingerprint, type Severity } from "./issue.ts";
import { at, getEntry, type PointerSegment } from "./model.ts";
import { fitsName, selectOperations, type OperationFilter } from "./operation-filter.ts";
import type { Rule, RuleMeta } from "./rules.ts";

export const PARAMETER_PLACES = ["header", "query", "path", "cookie"] as const;
export type ParameterPlace = (typeof PARAMETER_PLACES)[number];
type Names = readonly string[];
/** Where an operation is described. The API itself calls those of webhooks and callbacks. */
/** Those of GraphQL. */
export const ROOT_TYPES = ["query", "mutation", "subscription"] as const;
export const OPERATION_SOURCES = ["paths", "webhooks", "callbacks", ...ROOT_TYPES] as const;
export type OperationSource = (typeof OPERATION_SOURCES)[number];

/** All of these together, for the operations that fit `only` and not `except`. */
export interface Requirement extends Readonly<Partial<Record<ParameterPlace, Names>>> {
  readonly name: string;
  /** Default: only `paths`. */
  readonly in?: readonly OperationSource[];
  readonly only?: OperationFilter;
  readonly except?: OperationFilter;
  /** Of the operation itself, also `x-…`. */
  readonly field?: Names;
  /** Of the body of the request, or of the answers that `responses` names. */
  readonly property?: Names;
  readonly responses?: Names;
  readonly responseHeader?: Names;
  /** Of GraphQL operations. A directive can also be on the whole type. */
  readonly directive?: Names;
  readonly argument?: Names;
  /** An optional parameter or argument isn't enough. */
  readonly required?: boolean;
  readonly message?: string;
  readonly severity?: Severity | "off";
}

interface AttributePlace {
  readonly uri: string;
  readonly pointer: readonly PointerSegment[];
}
export interface BodyAttributes extends AttributePlace {
  /** Its name, if several operations can use it. */
  readonly shared?: string;
  /** Whether each form of the body that can have names has this one. */
  readonly property: (name: string) => boolean;
}
export interface AnswerAttributes extends BodyAttributes {
  readonly status: string;
  readonly header: (name: string) => boolean;
}
export interface OperationAttributes extends AttributePlace {
  readonly source: OperationSource;
  readonly method: string;
  /** The name of a webhook, callback or GraphQL operation. */
  readonly path: string;
  /** Of a callback: the same for the same operation, which can have several names. */
  readonly same?: object;
  /** Several paths lead to it. */
  readonly isShared: boolean;
  readonly tags: readonly string[];
  readonly field: (name: string) => boolean;
  /** What nobody can read counts as `required`, so that only what is surely wrong is reported. */
  readonly parameter: (where: ParameterPlace, name: string) => "required" | "optional" | "missing";
  /** Only GraphQL has these two. */
  readonly directive?: (name: string) => boolean;
  readonly argument?: (name: string) => "required" | "optional" | "missing";
  readonly request: () => BodyAttributes | undefined;
  /** Also of answers that can't be read. */
  readonly statuses: () => readonly string[];
  /** The same list for operations that share it. */
  readonly answers: () => readonly AnswerAttributes[];
}

export const REQUIRED: RuleMeta = {
  id: "apiward/required",
  category: "design",
  severity: "error",
  formats: ["openapi", "graphql"],
  why: "What every operation should have is easily forgotten in a new one, and nobody misses it until it is needed.",
  howToFix: "Add it to the operation. If this operation doesn't need it, add it to except of this entry of require in .apiward.yaml, so that the decision is seen in a review.",
  docs: guide("require"),
};

/** Knows after a check what it was used for. Only of the APIs of the project: a service is asked about endlessly many others. */
export interface RequireRule extends Rule {
  readonly used: {
    readonly requirements: readonly Requirement[];
    /** The APIs that were looked at, and the names of the entries that fitted an operation. */
    readonly apis: Set<string>;
    readonly names: Set<string>;
  };
}

/** Each entry is for one of the two, which `in` says. */
export const isForGraphql = ({ in: sources }: Pick<Requirement, "in">): boolean => sources?.some((s) => (ROOT_TYPES as readonly string[]).includes(s)) ?? false;

/** The entries whose `only` or `in` fitted no operation of `apis`. None before all of these were checked. */
export function unusedRequirements(rules: readonly Rule[], apis: readonly { readonly id: string; /** Undefined if only the file says it, and it wasn't read. */ readonly isGraphql: boolean | undefined }[]): string[] {
  const used = rules.flatMap((r) => ("used" in r ? [(r as RequireRule).used] : []));
  const wasChecked = (r: Requirement) => apis.every((a) => a.isGraphql === !isForGraphql(r) || used.some((u) => u.apis.has(a.id)));
  // Other notes are about `apis` that fit none, and about OpenAPI entries where all is GraphQL
  const hasApi = (r: Requirement) => apis.some(({ id, isGraphql }) => (isForGraphql(r) || isGraphql !== true) && (r.only?.apis?.some((pattern) => fitsName(pattern, id)) ?? true));
  const entries = new Map(used.flatMap((u) => u.requirements).map((r) => [r.name, r]));
  return [...entries.values()].filter((r) => (r.only !== undefined || r.in !== undefined) && hasApi(r) && wasChecked(r) && !used.some((u) => u.names.has(r.name))).map((r) => r.name);
}

const sourcesOf = (r: Requirement): readonly OperationSource[] => r.in ?? ["paths"];
const severityOf = ({ severity }: Requirement): Severity => (severity === undefined || severity === "off" ? "error" : severity);
const ORDER: readonly Severity[] = ["error", "warn", "info"];

/** `apis` are those of the project. */
export function requireRule(requirements: readonly Requirement[], packs: readonly Pick<FormatPack, "id" | "attributes">[], apis: readonly string[] = []): RequireRule {
  const known = new Set(apis);
  const all = requirements.filter((r) => r.severity !== "off");
  const used = { requirements: all, apis: new Set<string>(), names: new Set<string>() };
  return {
    used,
    meta: { ...REQUIRED, formats: [...(all.length === 0 || !all.every(isForGraphql) ? ["openapi"] : []), ...(all.some(isForGraphql) ? ["graphql"] : [])] },
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { graph } = ctx;
        const filters = all.map((r) => ({ requirement: r, only: r.only ?? {}, except: r.except }));
        const only = selectOperations(filters.map((f) => f.only), ctx.api.id);
        const except = selectOperations(filters.flatMap((f) => f.except ?? []), ctx.api.id);
        const isKnown = known.has(ctx.api.id);
        if (isKnown) used.apis.add(ctx.api.id);
        const isUsed = (r: Requirement) => void (isKnown && used.names.add(r.name));
        const isGraphql = ctx.api.format === "graphql";
        const mine = filters.filter((f) => only.filters.includes(f.only) && isForGraphql(f.requirement) === isGraphql);
        if (mine.length === 0) return;
        /** With the highest severity of the entries that they are about. */
        const problems = new Map<string, Severity>();
        /** The entry that asks. Without one, a problem is about all of them. */
        let asking: Requirement | undefined;
        const problem = (text: string, path?: string, source?: OperationSource) => {
          const fitting = mine.filter((f) => (source === undefined || sourcesOf(f.requirement).includes(source)) && (path === undefined || (only.path(path).filters.includes(f.only) && !(f.except !== undefined && f.except.methods === undefined && f.except.tags === undefined && except.path(path).filters.includes(f.except)))));
          const about = asking !== undefined ? [asking] : fitting.map((f) => f.requirement);
          // They could fit what wasn't looked at
          about.forEach(isUsed);
          const severities = [problems.get(text), ...about.map(severityOf)];
          const highest = ORDER.find((s) => severities.includes(s));
          if (highest !== undefined) problems.set(text, highest);
        };
        let left = MOST_REPORTED;
        const more = new Map<Severity, number>();
        const add = (uri: string, pointer: readonly PointerSegment[], message: string, severity: Severity, detail?: string) => {
          const doc = graph.documents.get(uri) ?? graph.entry;
          const node = doc && at(doc.root, pointer.slice(0, -1));
          if (doc === undefined) return;
          if (node === undefined || pointer.length === 0) ctx.reportAt(doc, [], doc.root, message, undefined, undefined, detail, severity);
          else ctx.reportAt(doc, pointer.slice(0, -1), node, message, String(pointer.at(-1)), undefined, detail, severity);
        };
        /** What operations share is only looked at once for each entry. */
        const done = new Map<Requirement, Set<unknown>>(all.map((r) => [r, new Set()]));
        const isNew = (r: Requirement, shared: unknown) => {
          const before = done.get(r);
          if (before?.has(shared) === true) return false;
          before?.add(shared);
          return true;
        };
        packs.find((p) => p.id === ctx.api.format)?.attributes?.(graph, ctx.api.version, (operation) => {
          const { method, path, tags } = operation;
          const [wanted, unwanted] = [only.path(path), except.path(path)];
          for (const { requirement: r, only: yes, except: no } of mine) {
            if (!sourcesOf(r).includes(operation.source) || !wanted.filters.includes(yes) || !only.fits(yes, method, tags)) continue;
            isUsed(r);
            asking = r;
            if (no !== undefined && unwanted.filters.includes(no) && except.fits(no, method, tags)) continue;
            if (operation.same !== undefined && !isNew(r, operation.same)) continue;
            const severity = severityOf(r);
            const report = ({ uri, pointer }: AttributePlace, who: string, what: string, name: string, isOptional = false) => {
              const message = `${who} needs the ${what} ${cut(name)}${isOptional ? " to be required, not optional" : ""}, as require.${r.name} says`;
              if (left > 0) left -= message.length + (r.message?.length ?? 0) + pointer.reduce((n: number, s) => n + String(s).length, 0);
              if (left <= 0) more.set(severity, (more.get(severity) ?? 0) + 1);
              // Another wording is no other problem for a baseline
              else add(uri, pointer, message, severity, r.message !== undefined ? `: ${r.message}` : undefined);
            };
            // Several paths can share an operation, and what one of them may do the other may not
            const place = operation.isShared ? { uri: graph.entry?.uri ?? "", pointer: [operation.source, path] } : operation;
            const who = isGraphql ? `${method} ${cut(path.slice(1))}` : `${method} ${KIND[operation.source]}${wanted.name}`;
            for (const where of PARAMETER_PLACES) for (const name of r[where] ?? []) {
              const is = operation.parameter(where, name);
              if (is === "missing" || (is === "optional" && r.required === true)) report(place, who, WHAT[where], name, is === "optional");
            }
            for (const name of r.directive ?? []) if (operation.directive?.(name.replace(/^@/, "")) === false) report(place, who, "directive", `@${name.replace(/^@/, "")}`);
            for (const name of r.argument ?? []) {
              const is = operation.argument?.(name);
              if (is === "missing" || (is === "optional" && r.required === true)) report(place, who, "argument", name, is === "optional");
            }
            for (const name of r.field ?? []) if (!operation.field(name)) report(place, who, "field", name);
            if (r.property !== undefined && r.responses === undefined) {
              const body = operation.request();
              if (body !== undefined && (body.shared === undefined || isNew(r, body.property))) {
                for (const name of r.property) if (!body.property(name)) report(body, body.shared !== undefined ? `The request body ${cut(body.shared)}` : `The request of ${who}`, "property", name);
              }
            }
            if (r.responses === undefined && r.responseHeader === undefined) continue;
            const answers = operation.answers();
            if (!isNew(r, answers)) continue;
            const described = new Set(r.responses === undefined ? [] : operation.statuses());
            for (const answer of answers) {
              if (r.responses?.some((pattern) => fitsStatus(pattern, answer.status, described)) === false) continue;
              if (answer.shared !== undefined && !isNew(r, answer.property)) continue;
              const from = answer.shared !== undefined ? `The answer ${cut(answer.shared)}` : `The answer ${answer.status} of ${who}`;
              for (const name of (r.responses !== undefined ? r.property : undefined) ?? []) if (!answer.property(name)) report(answer, from, "property", name);
              for (const name of r.responseHeader ?? []) if (!answer.header(name)) report(answer, from, "header", name);
            }
          }
          asking = undefined;
        }, problem, new Set(mine.flatMap((f) => sourcesOf(f.requirement))));
        // The number makes it another problem for a baseline once there are others
        const whole = isGraphql ? [] : [getEntry(graph.entry?.root, "swagger") === undefined ? "openapi" : "swagger"];
        for (const [text, severity] of problems) add(graph.entry?.uri ?? "", whole, `require can't be checked everywhere: ${text}`, severity);
        for (const [severity, n] of more) add(graph.entry?.uri ?? "", whole, `require finds ${n.toLocaleString("en-US")} more problems (${severity}) than can be listed`, severity);
      },
    }),
  };
}

const KIND: Readonly<Record<OperationSource, string>> = { paths: "", webhooks: "webhook ", callbacks: "callback ", query: "", mutation: "", subscription: "" };
const WHAT: Readonly<Record<ParameterPlace, string>> = { header: "header", query: "query parameter", path: "path parameter", cookie: "cookie" };
/** `4XX` stands for all of them. */
const fitsStatus = (pattern: string, status: string, described: ReadonlySet<string>): boolean => {
  if (pattern.toUpperCase() === status.toUpperCase()) return true;
  const isRange = (s: string) => /^[1-5]xx$/i.test(s);
  const isOne = (s: string) => /^\d{3}$/.test(s);
  // An API that has no 404 of its own describes it with 4XX
  return pattern[0] === status[0] && ((isRange(pattern) && isOne(status)) || (isOne(pattern) && isRange(status) && !described.has(pattern)));
};

const MOST_TEXT = 200;
/** Characters. Each place can have a long pointer, and there can be thousands of places. */
const MOST_REPORTED = 5_000_000;
const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}… (${fingerprint([text])})` : text);
