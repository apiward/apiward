/** What recorded requests use of a schema, for `apiward diff --traffic`. It has names of the schema only, and nothing that was sent. */
import { isString, unknownUse, type ApiUsage, type Compared, type Exchange, type Observed, type RawChange, type TrafficOperation, type UsageSummary } from "@apiward/engine";
import type { Schema } from "./schema.ts";

/** Takes the subject of a change that a request would notice, such as `Order.total`, `Query.orders(first)` or `Color.RED`. */
export type Use = (subject: string) => void;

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
    this.requests++;
    for (const o of result.operations) if (this.operations.has(o)) this.covered.add(o);
    const uses = this.pending.get(exchange);
    if (uses === undefined) return void this.unread++;
    const key = [...uses].sort().join("\n");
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
    const text = (side: typeof before | undefined) => (isString(side?.node) ? side.node.value : "");
    const required = direction === "input" && text(after).endsWith("!") && !text(before).endsWith("!");
    let wanted = subject;
    let isAround = false;
    if (/-added(?:-|$)/.test(kind) && kind !== "deprecation-added") {
      const around = kind === "input-one-of-added" ? subject : aroundOf(kind, subject);
      if (around === undefined) return undefined;
      [wanted, isAround] = [around, true];
    } else if (kind === "interface-removed") [wanted, isAround] = [subject.slice(0, subject.indexOf("&")), true];
    else if (kind === "directive-location-removed") [wanted, isAround] = [subject.slice(0, subject.indexOf(":")), true];
    else if (kind === "enum-value-removed" && direction === "output") [wanted, isAround] = [answered(subject.slice(0, subject.indexOf("."))), true];
    else if (/^(?:reference-|type-changed|default-|input-one-of-|directive-repeatable-|type-kind-)/.test(kind)) isAround = true;
    const owner = /^(.+)\(/.exec(wanted)?.[1] ?? (direction === "input" && /^[^@]+\./.test(wanted) ? wanted.slice(0, wanted.indexOf(".")) : undefined);

    const users = this.using(wanted);
    const could = owner === undefined ? undefined : this.using(owner);
    const sum = (list: Iterable<Alike>) => [...list].reduce((n, a) => n + a.count, 0);
    const of = could === undefined ? this.requests - this.unread : sum(could);
    const count = required && could !== undefined ? of - sum([...could].filter((a) => users.has(a))) : sum(users);
    const how = required && could !== undefined ? ({ missing: true } as const) : isAround ? ({ around: true } as const) : {};
    if (count > 0) return { status: "seen", in: where, count, of, ...how };
    if (this.unread > 0) return unknownUse(`${this.unread.toLocaleString("en-US")} of its ${this.requests.toLocaleString("en-US")} requests can't be read, such as those with only the ID of a query`, where);
    return of === 0 ? { status: "unobserved", in: where, count: 0 } : { status: "not-seen", in: where, count: 0, of, ...how };
  }

  /** A field of a type is also used by those who ask an interface for it. */
  private using(subject: string): ReadonlySet<Alike> {
    const dot = subject.indexOf(".");
    const type = dot === -1 || subject.startsWith("@") ? undefined : this.schema.type(subject.slice(0, dot));
    const same = [subject, ...(type?.interfaces ?? []).map((i) => `${i.name}${subject.slice(dot)}`)];
    return new Set(same.flatMap((s) => this.users.get(s) ?? []));
  }
}
