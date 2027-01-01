/** What recorded requests use of a schema, for `apiward diff --traffic`. It has names of the schema only, and nothing that was sent. */
import { byText, at, get, isString, unknownUse, type ApiUsage, type Compared, type Exchange, type Observed, type RawChange, type TrafficOperation, type UsageSummary } from "@apiward/engine";
import type { InputValue } from "../model.ts";
import type { Literal, Variable } from "../syntax/query.ts";
import type { Budget } from "./budget.ts";
import type { Schema } from "./schema.ts";

/** What one request uses. */
export interface Use {
  /** Takes the subject of a change that the request would notice, such as `Order.total`, `Query.orders(first)` or `Color.RED`. */
  readonly add: (subject: string) => void;
  /** The same for what has no value somewhere, or maybe not. */
  readonly lacks: (subject: string) => void;
  /** Only if nobody knows what is sent: what a variable can have in one request and not in another. */
  readonly perhaps?: (subject: string) => void;
  /** Its `variables`. */
  readonly sent: Readonly<Record<string, unknown>>;
}

/** Somewhere in the request, an argument or input field has no value, or null. It can have one in another place. */
const leftOut = (subject: string): string => `${subject} left out`;
const asNull = (subject: string): string => `${subject} as null`;
/** Its variable can be null, whatever was sent. Where null isn't allowed, a server refuses the query for that (spec §5.8.5). */
const maybeNull = (subject: string): string => `${subject} by a nullable variable`;

type Given = Literal | { readonly kind: "text" | "list" | "object" } | { readonly kind: "json"; readonly value: unknown };

/** Which arguments or input fields are named in one place, and which of all have no value there. */
export function noteGiven(use: Use, budget: Budget, subjectOf: (name: string) => string, all: ReadonlyMap<string, InputValue>, given: readonly (readonly [name: string, value: Given])[], variables: ReadonlyMap<string, Variable>): void {
  budget.spend(all.size);
  const values = new Map(given);
  for (const name of all.keys()) {
    const subject = subjectOf(name);
    const value = values.get(name);
    if (value !== undefined) use.add(subject);
    const variable = value?.kind === "variable" ? variables.get(value.name) : undefined;
    const isNullable = variable !== undefined && !variable.type.endsWith("!");
    if (isNullable && (variable.default === undefined || variable.default.kind === "null")) use.lacks(maybeNull(subject));
    if (isNullable && use.perhaps !== undefined) {
      use.perhaps(asNull(subject));
      if (variable.default === undefined) use.perhaps(leftOut(subject));
      continue;
    }
    const is = value === undefined ? undefined : valueOf(value, use, variables);
    if (is === undefined) use.lacks(leftOut(subject));
    else if (is === null) use.lacks(asNull(subject));
  }
}

/** All that a value of one of these types could have: for variables that nobody knows. */
export function noteAll(schema: Schema, budget: Budget, types: Iterable<string>, uses: Set<string>): void {
  const seen = new Set(types);
  for (const name of seen) {
    const type = schema.type(name);
    budget.spend(1 + (type?.inputFields.size ?? 0) + (type?.values.size ?? 0));
    uses.add(name);
    if (type?.kind === "ENUM") for (const value of type.values.keys()) uses.add(`${name}.${value}`);
    if (type?.kind !== "INPUT_OBJECT") continue;
    for (const field of type.inputFields.values()) {
      const subject = `${name}.${field.name}`;
      for (const s of [subject, leftOut(subject), asNull(subject)]) uses.add(s);
      seen.add(schema.named(field.type));
    }
  }
}

/** Undefined for none, as for a variable that isn't sent, and null for null. */
function valueOf(given: Given, { sent }: Use, variables: ReadonlyMap<string, Variable>): true | null | undefined {
  if (given.kind === "json") return given.value === undefined ? undefined : given.value === null ? null : true;
  if (given.kind === "null") return null;
  if (given.kind !== "variable") return true;
  if (Object.hasOwn(sent, given.name)) return sent[given.name] === null ? null : true;
  const preset = variables.get(given.name)?.default;
  return preset === undefined ? undefined : preset.kind === "null" ? null : true;
}

/** An enum says another thing in answers than in requests. Not a subject: no name has a space. */
export const answered = (type: string): string => `${type} in answers`;

/** Requests that use the same: there are far fewer of these, as programs send the same queries each time. */
interface Alike {
  readonly uses: ReadonlySet<string>;
  count: number;
}

/** What the old schema doesn't have can't be used, only what it was added to. Undefined: that doesn't matter to anyone. */
function aroundOf(kind: string, subject: string): string | undefined {
  switch (kind) {
    case "argument-added-required":
    case "directive-argument-added-required":
      return subject.slice(0, subject.indexOf("("));
    case "input-field-added-required":
      return subject.slice(0, subject.indexOf("."));
    case "enum-value-added":
      return answered(subject.slice(0, subject.indexOf(".")));
    case "union-member-added":
      return subject.slice(0, subject.indexOf("|"));
    default:
      return undefined;
  }
}

export class GraphqlUsage implements ApiUsage {
  private readonly schema: Schema;
  private readonly operations: ReadonlySet<TrafficOperation>;
  /** From the comparison of a request until it is known that it was for this API. */
  private readonly pending = new WeakMap<Exchange, ReadonlySet<string>>();
  private readonly all = new Map<string, Alike>();
  private readonly users = new Map<string, Alike[]>();
  private readonly covered = new Set<TrafficOperation>();
  private requests = 0;
  /** Those of them that nobody can read, such as the ID of a query. */
  private unread = 0;
  private from: string | undefined;
  private to: string | undefined;

  constructor(schema: Schema, operations: readonly TrafficOperation[]) {
    this.schema = schema;
    this.operations = new Set(operations);
  }

  /** All that a request uses. */
  found(exchange: Exchange, uses: ReadonlySet<string>): void {
    this.pending.set(exchange, uses);
  }

  add(result: Compared, exchange: Exchange): void {
    const { time } = exchange;
    if (time !== undefined) {
      if (this.from === undefined || time < this.from) this.from = time;
      if (this.to === undefined || time > this.to) this.to = time;
    }
    for (const o of result.operations) if (this.operations.has(o)) this.covered.add(o);
    this.count(this.pending.get(exchange));
  }

  /** One request. Without what it uses if it can't be read. */
  count(uses: ReadonlySet<string> | undefined): void {
    this.requests++;
    if (uses === undefined) return void this.unread++;
    const key = [...uses].sort(byText).join("\n");
    let alike = this.all.get(key);
    if (alike === undefined) {
      this.all.set(key, (alike = { uses, count: 0 }));
      for (const use of uses) {
        const users = this.users.get(use);
        if (users === undefined) this.users.set(use, [alike]);
        else users.push(alike);
      }
    }
    alike.count++;
  }

  summary(): UsageSummary {
    return { requests: this.requests, operations: { covered: this.covered.size, all: this.operations.size }, ...(this.from !== undefined && this.to !== undefined ? { from: this.from, to: this.to } : {}) };
  }

  observed({ kind, direction, subject, before, after }: RawChange): Observed | undefined {
    if (before === undefined) return undefined;
    const where = "requests";
    const typeOf = (side: typeof before | undefined) => (isString(side?.node) ? side.node.value : undefined);
    const [was, is] = direction === "input" ? [typeOf(before), typeOf(after)] : [];
    const dot = subject.indexOf(".");
    let wanted = subject;
    let isAround = false;
    if (/-added(?:-|$)/.test(kind) && kind !== "deprecation-added") {
      const around = kind === "input-one-of-added" ? subject : aroundOf(kind, subject);
      if (around === undefined) return undefined;
      [wanted, isAround] = [around, true];
    } else if (kind === "interface-removed") [wanted, isAround] = [subject.slice(0, subject.indexOf("&")), true];
    else if (kind === "directive-location-removed") [wanted, isAround] = [subject.slice(0, subject.indexOf(":")), true];
    else if (kind === "enum-value-removed" && direction === "output") [wanted, isAround] = [answered(subject.slice(0, dot)), true];
    else if (/^(?:reference-|input-one-of-|directive-repeatable-|type-kind-)/.test(kind)) isAround = true;
    const owner = /^(.+)\(/.exec(wanted)?.[1] ?? (direction === "input" && /^[^@]+\./.test(wanted) ? wanted.slice(0, wanted.indexOf(".")) : undefined);

    // A default is for those who leave it out. Without it, or with only a new "!", the same ones break
    const lostDefault = direction === "input" && kind === "reference-narrowed" && was === undefined;
    const isMissing = kind === "default-value-changed" || lostDefault || (was !== undefined && is === `${was}!`);
    // The type is in the argument or field, next to its default
    const hasDefault = is !== undefined && after !== undefined && get(at(after.doc.root, after.pointer.slice(0, -1)), "default") !== undefined;
    const without = [...(hasDefault ? [] : [leftOut(wanted)]), ...(kind === "default-value-changed" ? [] : [asNull(wanted), ...(hasDefault ? [] : [maybeNull(wanted)])])];
    const becameRequired = was !== undefined && is?.endsWith("!") === true && !was.endsWith("!");
    // The name of an enum is another one where it is only answered
    const isType = kind === "type-removed" || kind === "type-kind-changed";
    const users = this.using(...(isMissing ? without : [wanted, ...(becameRequired ? without : []), ...(isType ? [answered(wanted)] : [])]));
    const sum = (list: Iterable<Alike>) => [...list].reduce((n, a) => n + a.count, 0);
    const of = owner === undefined ? this.requests - this.unread : sum(this.using(owner));
    const count = sum(users);
    const how = isMissing ? ({ missing: true } as const) : isAround ? ({ around: true } as const) : {};
    if (count > 0) return { status: "seen", in: where, count, of, ...how };
    const events = this.schema.root("subscription")?.name;
    if (subject === "schema.subscription" || (events !== undefined && (subject === events || subject.startsWith(`${events}.`)))) return unknownUse("recordings rarely have subscriptions, which don't go over HTTP", where);
    if (this.unread > 0) return unknownUse(`${this.unread.toLocaleString("en-US")} of its ${this.requests.toLocaleString("en-US")} requests can't be read, such as those with only the ID of a query`, where);
    return of === 0 ? { status: "unobserved", in: where, count: 0 } : { status: "not-seen", in: where, count: 0, of, ...how };
  }

  /** Those who use one of these. A field of a type is also used by those who ask an interface for it. */
  private using(...subjects: readonly string[]): ReadonlySet<Alike> {
    const out = new Set<Alike>();
    for (const subject of subjects) {
      const dot = subject.indexOf(".");
      const type = dot === -1 || subject.startsWith("@") ? undefined : this.schema.type(subject.slice(0, dot));
      for (const s of [subject, ...(type?.interfaces ?? []).map((i) => `${i.name}${subject.slice(dot)}`)]) for (const a of this.users.get(s) ?? []) out.add(a);
    }
    return out;
  }
}
