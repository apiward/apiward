/** What a mock remembers, for each session apart (ADR 0011). Nothing is written to the disk, and all of it has limits. */
import type { MockSession } from "@apiward/engine";

export interface SessionLimits {
  readonly sessions: number;
  /** Resources in one session. */
  readonly resources: number;
  /** Characters of one session, and of all together. */
  readonly each: number;
  readonly all: number;
}
const LIMITS: SessionLimits = { sessions: 1000, resources: 10_000, each: 20_000_000, all: 100_000_000 };

interface Session {
  readonly resources: Map<string, string>;
  readonly counts: Map<string, number>;
  /** By the key of the request. The oldest ones make room for resources. */
  readonly answers: Map<string, string>;
  size: number;
  /** Of the answers alone. */
  answersSize: number;
}

export class Sessions {
  /** The one that was used last is at the end. */
  private readonly all = new Map<string, Session>();
  private readonly limits: SessionLimits;
  private readonly log: (line: string) => void;
  private size = 0;

  constructor(log: (line: string) => void, limits: Partial<SessionLimits> = {}) {
    this.log = log;
    this.limits = { ...LIMITS, ...limits };
  }

  /** What an API sees of a session. The same name is another place for each API. */
  of(api: string, name: string): MockSession {
    const at = (key: string) => `${api}\n${key}`;
    return {
      get: (key) => this.use(name)?.resources.get(at(key)),
      set: (key, json) => this.set(name, at(key), json),
      delete: (key) => this.remove(name, at(key)),
      list: (start) => {
        const out: string[] = [];
        for (const [key, json] of this.use(name)?.resources ?? []) if (key.startsWith(at(start))) out.push(json);
        return out;
      },
      answered: (key) => this.use(name)?.answers.get(at(key)),
      remember: (key, answer) => this.remember(name, at(key), answer),
      next: (key) => {
        const { counts } = this.use(name) ?? this.add(name);
        const count = counts.get(at(key)) ?? 0;
        counts.set(at(key), count + 1);
        return count;
      },
    };
  }

  list(): { readonly name: string; readonly resources: number }[] {
    return [...this.all].map(([name, s]) => ({ name, resources: s.resources.size })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** Forgets one session, or all. */
  reset(name?: string): void {
    for (const n of name === undefined ? [...this.all.keys()] : [name]) {
      this.size -= this.all.get(n)?.size ?? 0;
      this.all.delete(n);
    }
  }

  private use(name: string): Session | undefined {
    const session = this.all.get(name);
    if (session === undefined) return undefined;
    this.all.delete(name);
    this.all.set(name, session);
    return session;
  }

  private add(name: string): Session {
    const session: Session = { resources: new Map(), counts: new Map(), answers: new Map(), size: 0, answersSize: 0 };
    this.all.set(name, session);
    if (this.all.size > this.limits.sessions) this.forgetOldest();
    return session;
  }

  private set(name: string, key: string, json: string): boolean {
    const session = this.use(name) ?? this.add(name);
    const before = session.resources.get(key);
    const more = key.length + json.length - (before === undefined ? 0 : key.length + before.length);
    if (session.size - session.answersSize + more > this.limits.each || (before === undefined && session.resources.size >= this.limits.resources)) return false;
    while (session.size + more > this.limits.each) this.forgetAnswer(session);
    session.resources.set(key, json);
    this.grow(session, more);
    return true;
  }

  private remember(name: string, key: string, answer: string): void {
    const session = this.use(name) ?? this.add(name);
    const more = key.length + answer.length;
    this.forgetAnswer(session, key);
    if (session.size - session.answersSize + more > this.limits.each) return;
    while (session.answers.size >= this.limits.resources || session.size + more > this.limits.each) this.forgetAnswer(session);
    session.answers.set(key, answer);
    session.answersSize += more;
    this.grow(session, more);
  }

  private grow(session: Session, more: number): void {
    session.size += more;
    this.size += more;
    if (this.size <= this.limits.all) return;
    // Resources of other tests are worth more than answers that may be asked for again
    for (const s of this.all.values()) while (this.size > this.limits.all && s.answers.size > 0) this.forgetAnswer(s);
    while (this.size > this.limits.all && this.all.size > 1) this.forgetOldest();
  }

  /** The oldest, if none is named. */
  private forgetAnswer(session: Session, key = session.answers.keys().next().value): void {
    const answer = key === undefined ? undefined : session.answers.get(key);
    if (key === undefined || answer === undefined) return;
    const size = key.length + answer.length;
    session.answers.delete(key);
    session.answersSize -= size;
    session.size -= size;
    this.size -= size;
  }

  private remove(name: string, key: string): void {
    const session = this.use(name);
    const json = session?.resources.get(key);
    if (session === undefined || json === undefined) return;
    session.resources.delete(key);
    session.size -= key.length + json.length;
    this.size -= key.length + json.length;
  }

  private forgetOldest(): void {
    const [oldest] = this.all.keys();
    if (oldest === undefined) return;
    this.reset(oldest);
    this.log(`  ⚠ There is no room for more sessions, so the mock forgot the one that wasn't used for the longest time: ${oldest}`);
  }
}
