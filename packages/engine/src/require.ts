/** `require` in `.apiward.yaml` as a rule: what each operation has to have, such as a header or a field of the team. */
import type { FormatPack } from "./format.ts";
import { guide } from "./guide.ts";
import { fingerprint, type Severity } from "./issue.ts";
import { at, getEntry, type PointerSegment } from "./model.ts";
import { selectOperations, type OperationFilter } from "./operation-filter.ts";
import type { Rule, RuleMeta } from "./rules.ts";

export const PARAMETER_PLACES = ["header", "query", "path", "cookie"] as const;
export type ParameterPlace = (typeof PARAMETER_PLACES)[number];
type Names = readonly string[];

/** All of these together, for the operations that fit `only` and not `except`. */
export interface Requirement extends Readonly<Partial<Record<ParameterPlace, Names>>> {
  readonly name: string;
  readonly only?: OperationFilter;
  readonly except?: OperationFilter;
  /** Of the operation itself, also `x-…`. */
  readonly field?: Names;
  /** Of the body of the request, or of the answers that `responses` names. */
  readonly property?: Names;
  readonly responses?: Names;
  readonly responseHeader?: Names;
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
  readonly method: string;
  readonly path: string;
  readonly tags: readonly string[];
  readonly field: (name: string) => boolean;
  readonly parameter: (where: ParameterPlace, name: string) => boolean;
  readonly request: () => BodyAttributes | undefined;
  /** The same list for operations that share it. */
  readonly answers: () => readonly AnswerAttributes[];
}

export const REQUIRED: RuleMeta = {
  id: "apiward/required",
  category: "design",
  severity: "error",
  formats: ["openapi"],
  why: "What every operation should have is easily forgotten in a new one, and nobody misses it until it is needed.",
  howToFix: "Add it to the operation. If this operation doesn't need it, add it to except of this entry of require in .apiward.yaml, so that the decision is seen in a review.",
  docs: guide("require"),
};

export function requireRule(requirements: readonly Requirement[], read: FormatPack["attributes"]): Rule {
  const all = requirements.filter((r) => r.severity !== "off");
  return {
    meta: REQUIRED,
    create: (ctx) => ({
      visit: {},
      end: () => {
        const { graph } = ctx;
        const filters = all.map((r) => ({ requirement: r, only: r.only ?? {}, except: r.except }));
        const only = selectOperations(filters.map((f) => f.only), ctx.api.id);
        const except = selectOperations(filters.flatMap((f) => f.except ?? []), ctx.api.id);
        let left = MOST_REPORTED;
        const more = new Map<Severity, number>();
        const add = (uri: string, pointer: readonly PointerSegment[], message: string, severity: Severity) => {
          const doc = graph.documents.get(uri) ?? graph.entry;
          const node = doc && at(doc.root, pointer.slice(0, -1));
          if (doc === undefined) return;
          if (node === undefined || pointer.length === 0) ctx.reportAt(doc, [], doc.root, message, undefined, undefined, undefined, severity);
          else ctx.reportAt(doc, pointer.slice(0, -1), node, message, String(pointer.at(-1)), undefined, undefined, severity);
        };
        /** What operations share is only looked at once for each entry. */
        const done = new Map<Requirement, Set<unknown>>(all.map((r) => [r, new Set()]));
        const isNew = (r: Requirement, shared: unknown) => {
          const before = done.get(r);
          if (before?.has(shared) === true) return false;
          before?.add(shared);
          return true;
        };
        const problems = read?.(graph, ctx.api.version, (operation) => {
          const { method, path, tags } = operation;
          const [wanted, unwanted] = [only.path(path), except.path(path)];
          for (const { requirement: r, only: yes, except: no } of filters) {
            if (!wanted.filters.includes(yes) || !only.fits(yes, method, tags)) continue;
            if (no !== undefined && unwanted.filters.includes(no) && except.fits(no, method, tags)) continue;
            const severity = r.severity === undefined || r.severity === "off" ? "error" : r.severity;
            const report = ({ uri, pointer }: AttributePlace, who: string, what: string, name: string) => {
              const message = `${who} needs the ${what} ${cut(name)}${r.message !== undefined ? `: ${r.message}` : `, as require.${r.name} says`}`;
              if (left > 0) left -= message.length + pointer.reduce((n: number, s) => n + String(s).length, 0);
              if (left <= 0) more.set(severity, (more.get(severity) ?? 0) + 1);
              else add(uri, pointer, message, severity);
            };
            // Several paths can share an operation, and what one of them may do the other may not
            const [root, own] = operation.pointer;
            const isShared = operation.uri !== graph.entry?.uri || root !== "paths" || own !== path;
            const place = isShared ? { uri: graph.entry?.uri ?? "", pointer: ["paths", path] } : operation;
            const who = `${method} ${wanted.name}`;
            for (const where of PARAMETER_PLACES) for (const name of r[where] ?? []) if (!operation.parameter(where, name)) report(place, who, WHAT[where], name);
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
            for (const answer of answers) {
              if (r.responses?.some((pattern) => fitsStatus(pattern, answer.status)) === false) continue;
              if (answer.shared !== undefined && !isNew(r, answer.property)) continue;
              const from = answer.shared !== undefined ? `The answer ${cut(answer.shared)}` : `The answer ${answer.status} of ${who}`;
              for (const name of (r.responses !== undefined ? r.property : undefined) ?? []) if (!answer.property(name)) report(answer, from, "property", name);
              for (const name of r.responseHeader ?? []) if (!answer.header(name)) report(answer, from, "header", name);
            }
          }
        });
        // The number makes it another problem for a baseline once there are others
        const whole = [getEntry(graph.entry?.root, "swagger") === undefined ? "openapi" : "swagger"];
        const highest = (["error", "warn", "info"] as const).find((s) => all.some((r) => (r.severity ?? "error") === s)) ?? "error";
        for (const problem of problems ?? []) add(graph.entry?.uri ?? "", whole, `require can't be checked everywhere: ${problem}`, highest);
        for (const [severity, n] of more) add(graph.entry?.uri ?? "", whole, `require finds ${n.toLocaleString("en-US")} more problems (${severity}) than can be listed`, severity);
      },
    }),
  };
}

const WHAT: Readonly<Record<ParameterPlace, string>> = { header: "header", query: "query parameter", path: "path parameter", cookie: "cookie" };
/** `4XX` stands for all of them. */
const fitsStatus = (pattern: string, status: string): boolean => pattern.toUpperCase() === status.toUpperCase() || (/^[1-5]xx$/i.test(pattern) && /^\d{3}$/.test(status) && pattern[0] === status[0]);

const MOST_TEXT = 200;
/** Characters. Each place can have a long pointer, and there can be thousands of places. */
const MOST_REPORTED = 5_000_000;
const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}… (${fingerprint([text])})` : text);
