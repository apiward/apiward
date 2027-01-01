import { byText } from "./order.ts";
import type { Position } from "./model.ts";
import type { Trace } from "./trace.ts";

export type Severity = "error" | "warn" | "info" | "hint";

export type Category =
  | "syntax"
  | "compliance"
  | "security"
  | "design"
  | "naming"
  | "docs"
  | "governance"
  | "lifecycle";

/** Where an issue is, always in the original source file (FR-OUT-2). */
export interface Location {
  readonly uri: string;
  /** JSON pointer (or a format's own path) of the node the issue is about. */
  readonly pointer: string;
  readonly range: { readonly start: Position; readonly end: Position };
}

export interface Issue {
  readonly ruleId: string;
  readonly severity: Severity;
  readonly category: Category;
  readonly message: string;
  /** Why it matters, in plain language. */
  readonly why: string;
  /** What to do about it, in a sentence or two. */
  readonly howToFix?: string;
  /** Spec section or rule documentation URL. */
  readonly docs: string;
  readonly api: string;
  readonly format: string;
  readonly location: Location;
  readonly fingerprint: string;
  /** Set when a baseline or waiver accepts this issue: reported, but never fails the run. */
  readonly suppressed?: Suppression;
  /** Which operations lead to it, and through which references. Only if it was asked for (`CheckOptions.trace`). */
  readonly trace?: Trace;
}

/** Why an issue doesn't count (FR-BL-2, FR-WV-1). */
export interface Suppression {
  readonly kind: "baseline" | "waiver";
  readonly reason?: string;
  readonly owner?: string;
  readonly expires?: string;
  /** Where the waiver is declared. */
  readonly source?: string;
}

export const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2, hint: 3 };

/** Deterministic order (NFR-DET-1): API → file → position → rule → message. */
export function compareIssues(a: Issue, b: Issue): number {
  return (
    byText(a.api, b.api) ||
    byText(a.location.uri, b.location.uri) ||
    a.location.range.start.line - b.location.range.start.line ||
    a.location.range.start.column - b.location.range.start.column ||
    byText(a.ruleId, b.ruleId) ||
    byText(a.message, b.message)
  );
}

/**
 * Stable fingerprint (architecture §3.7): rule + API + pointer + message, without the detail that a rule adds to it.
 * Never includes line numbers, so unrelated edits don't change it.
 * FNV-1a, 64-bit, hex: deterministic and dependency-free.
 */
export function fingerprint(parts: readonly string[]): string {
  return hex(parts.reduce((hash, part) => add(hash, part), START));
}

/** For many places in one API: what long pointers start with is only read once. */
export class Fingerprints {
  /** By rule and file, the last long pointer with the hash after each block of it. */
  private readonly last = new Map<string, { readonly pointer: string; readonly after: readonly Hash[] }>();

  of(before: readonly string[], pointer: string, message: string): string {
    if (pointer.length < 2 * BLOCK) return fingerprint([...before, pointer, message]);
    const key = JSON.stringify(before);
    const last = this.last.get(key);
    const after: Hash[] = [];
    let at = 0;
    // Comparing a block is many times as fast as hashing it
    while (last !== undefined && after.length < last.after.length && pointer.slice(at, at + BLOCK) === last.pointer.slice(at, at + BLOCK)) {
      after.push(last.after[after.length] as Hash);
      at += BLOCK;
    }
    let hash = after.at(-1) ?? before.reduce((hash, part) => add(hash, part), START);
    for (; at + BLOCK <= pointer.length; at += BLOCK) after.push((hash = read(hash, pointer, at, at + BLOCK)));
    this.last.set(key, { pointer, after });
    return hex(add(separate(read(hash, pointer, at, pointer.length)), message));
  }
}

const BLOCK = 4096;

/** Both halves of 64 bits, as 32-bit integers. */
interface Hash {
  readonly hi: number;
  readonly lo: number;
}

const START: Hash = { hi: 0xcbf29ce4 - 2 ** 32, lo: 0x84222325 - 2 ** 32 };
const add = (hash: Hash, part: string): Hash => separate(read(hash, part, 0, part.length));
const separate = (hash: Hash): Hash => read(hash, "\u001f", 0, 1);
const hex = ({ hi, lo }: Hash) => [hi, lo].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("");

function read({ hi, lo }: Hash, text: string, from: number, to: number): Hash {
  // 64-bit FNV-1a in two 32-bit halves (hi:lo); same output as the BigInt version, no BigInt allocation.
  // prime = 2^40 + 0x1b3, so x * prime mod 2^64 = x * 0x1b3 + ((lo << 8) << 32).
  // In one loop, with both halves as 32-bit integers: a pointer can be long, and each finding has one.
  for (let i = from; i < to; i++) {
    lo ^= text.charCodeAt(i);
    const t = (lo >>> 0) * 0x1b3;
    hi = (Math.imul(hi, 0x1b3) + Math.floor(t / 4294967296) + (lo << 8)) | 0;
    lo = Math.imul(lo, 0x1b3);
  }
  return { hi, lo };
}

export interface Advice {
  readonly why: string;
  readonly howToFix?: string;
}

/** What to say once for each rule. One that is for several formats can have a text for each, on lines of their own. */
export function adviceOf(issues: Iterable<Pick<Issue, "ruleId" | "why" | "howToFix">>): ReadonlyMap<string, Advice> {
  const all = new Map<string, { readonly why: Set<string>; readonly howToFix: Set<string> }>();
  for (const { ruleId, why, howToFix } of issues) {
    let known = all.get(ruleId);
    if (known === undefined) all.set(ruleId, (known = { why: new Set(), howToFix: new Set() }));
    if (why) known.why.add(why);
    if (howToFix !== undefined) known.howToFix.add(howToFix);
  }
  return new Map([...all].map(([id, a]) => [id, { why: [...a.why].join("\n"), ...(a.howToFix.size > 0 ? { howToFix: [...a.howToFix].join("\n") } : {}) }]));
}
