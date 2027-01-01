/** Finds text inside the operations: parameters, properties, statuses, values and descriptions. What is found is what the page shows. */
import type { ApiDocs, DocsOperation, DocsSchema } from "@apiward/engine";

/** One operation, with the best of its places. */
export interface DocsHit {
  /** Its place in the overview. */
  readonly index: number;
  /** Such as "200 · items · id". */
  readonly where: string;
  /** What is written there around the words, if they aren't in the name. */
  readonly text?: string;
  /** How to get there, for the page. */
  readonly steps: readonly string[];
  /** Places in this operation. */
  readonly places: number;
}

export interface DocsFound {
  readonly hits: readonly DocsHit[];
  /** Operations that aren't listed. */
  readonly more: number;
  /** The description is so large that only its first part was searched. */
  readonly partial: boolean;
}

/** A way from the operation to a place, without a list for each of hundreds of thousands. */
interface Way {
  readonly step: string;
  readonly up: Way | undefined;
}
type Visit = (name: string, text: string, way: Way | undefined) => void;

/** The texts of an operation, or of a schema that opens on its own. Each place has a line: its name, a tab, and its text. */
interface Unit {
  readonly of: { readonly index: number } | { readonly key: string };
  readonly lines: string;
}

/** A unit that leads to what was found: by way of the next one, or itself. */
interface Lead {
  readonly unit: number;
  readonly next?: { readonly way: Way | undefined; readonly lead: Lead };
}

interface Read {
  readonly units: readonly Unit[];
  /** By the key of a schema, where it can be opened from. */
  readonly from: ReadonlyMap<string, readonly { readonly unit: number; readonly way: Way | undefined }[]>;
  readonly partial: boolean;
}

const MOST_HITS = 50;
/** Stripe's API has 15 million. */
const MOST_TEXT = 50_000_000;
/** The page moves on in between. */
const PAUSE_AFTER = 12;
const AROUND = 60;

const wordsOf = (text: string) => text.toLowerCase().split(/\s+/).filter((w) => w !== "");
const pause = () => new Promise<void>((done) => setTimeout(done));

export class Finder {
  private readonly docs: ApiDocs;
  private known: Promise<Read> | undefined;

  constructor(docs: ApiDocs) {
    this.docs = docs;
  }

  async find(text: string): Promise<DocsFound> {
    const words = wordsOf(text);
    if (words.length === 0) return { hits: [], more: 0, partial: false };
    const read = await (this.known ??= this.read());
    const inUnit = read.units.map(({ lines }) => bestOf(lines, words));
    const best = new Map<number, { readonly rank: number; readonly far: number; readonly lead: Lead }>();
    for (const rank of [0, 1, 2]) {
      const seen = new Set<number>();
      let leads: Lead[] = inUnit.flatMap((b, unit) => (b?.rank === rank ? [{ unit }] : []));
      for (const { unit } of leads) seen.add(unit);
      // Each schema once, by the shortest way
      for (let far = 0; leads.length > 0; far++) {
        const after: Lead[] = [];
        for (const lead of leads) {
          const { of } = read.units[lead.unit] as Unit;
          if ("index" in of) {
            if (!best.has(of.index)) best.set(of.index, { rank, far, lead });
          } else for (const { unit, way } of read.from.get(of.key) ?? []) if (!seen.has(unit)) (seen.add(unit), after.push({ unit, next: { way, lead } }));
        }
        leads = after;
      }
    }
    const sorted = [...best].sort(([i, a], [j, b]) => a.rank - b.rank || a.far - b.far || i - j);
    return {
      hits: sorted.slice(0, MOST_HITS).map(([index, { lead }]) => {
        const steps: string[] = [];
        let at = lead;
        for (; at.next !== undefined; at = at.next.lead) steps.push(...stepsOf(at.next.way));
        const { line, places } = inUnit[at.unit] as Best;
        return { index, places, ...this.place(read.units[at.unit] as Unit, line, steps, words) };
      }),
      more: Math.max(0, sorted.length - MOST_HITS),
      partial: read.partial,
    };
  }

  /** Once, when somebody searches for the first time. */
  private async read(): Promise<Read> {
    const units: Unit[] = [];
    const from = new Map<string, { unit: number; way: Way | undefined }[]>();
    const later: string[] = [];
    let left = MOST_TEXT;
    let since = performance.now();
    const add = async (of: Unit["of"]) => {
      if (left <= 0) return;
      const lines: string[] = [];
      const own = new Set<string>();
      this.walk(of, (name, text) => {
        const line = `${oneLine(name)}\t${oneLine(text)}`;
        left -= line.length + 20;
        lines.push(line);
      }, (key, way) => {
        if (own.has(key)) return;
        own.add(key);
        left -= 20;
        const known = from.get(key);
        if (known !== undefined) return void known.push({ unit: units.length, way });
        from.set(key, [{ unit: units.length, way }]);
        later.push(key);
      });
      units.push({ of, lines: lines.join("\n").toLowerCase() });
      if (performance.now() - since > PAUSE_AFTER) (await pause(), (since = performance.now()));
    };
    for (const index of this.docs.overview().operations.keys()) await add({ index });
    // It grows on the way
    for (const key of later) await add({ key });
    return { units, from, partial: left <= 0 };
  }

  /** The same places in the same order each time. */
  private walk(of: Unit["of"], visit: Visit, more: (key: string, way: Way | undefined) => void): void {
    const inside = (schema: DocsSchema, at: Way | undefined) => {
      for (const p of schema.properties ?? []) {
        const next = { step: `p:${p.name}`, up: at };
        visit(p.name, textOf(p.schema), next);
        inside(p.schema, next);
      }
      for (const [i, { list }] of (schema.variants ?? []).entries()) for (const [j, v] of list.entries()) {
        const next = { step: `v:${i}:${j}`, up: at };
        visit("", textOf(v), next);
        inside(v, next);
      }
      if (schema.more !== undefined) more(schema.more, at);
    };
    if ("key" in of) {
      const schema = this.docs.schema(of.key);
      if (schema !== undefined) inside(schema, undefined);
      return;
    }
    const o = this.docs.operation(of.index);
    if (o === undefined) return;
    const parameters = (list: DocsOperation["parameters"], kind: string, up?: Way) => {
      for (const p of list) {
        const next = { step: `${kind}:${kind === "param" ? `${p.in}:` : ""}${p.name}`, up };
        visit(p.name, [p.about, textOf(p.schema)].join(" "), next);
        inside(p.schema, next);
      }
    };
    const media = (list: readonly { readonly type: string; readonly schema?: DocsSchema }[], up: Way) => {
      for (const [i, { type, schema }] of list.entries()) {
        const next = { step: `media:${i}`, up };
        visit(type, schema === undefined ? "" : textOf(schema), next);
        if (schema !== undefined) inside(schema, next);
      }
    };
    visit(o.id ?? "", o.about ?? "", undefined);
    parameters(o.parameters, "param");
    if (o.body !== undefined) {
      const at = { step: "body", up: undefined };
      visit("", o.body.about ?? "", at);
      media(o.body.media, at);
    }
    for (const r of o.responses) {
      const at = { step: `response:${r.name}`, up: undefined };
      visit(r.name, r.about ?? "", at);
      parameters(r.headers, "header", at);
      media(r.media, at);
    }
  }

  private place(unit: Unit, line: number, before: readonly string[], words: readonly string[]): Pick<DocsHit, "where" | "text" | "steps"> {
    let [at, name, text]: [number, string, string] = [0, "", ""];
    let way: Way | undefined;
    this.walk(unit.of, (n, t, w) => {
      if (at++ === line) [name, text, way] = [n, t, w];
    }, () => {});
    const steps = [...before, ...stepsOf(way)];
    const inName = words.every((w) => name.toLowerCase().includes(w));
    const where = steps.length > 0 ? steps.flatMap(labelOf).join(" · ") : inName ? name : "Description";
    return { where, steps, ...(inName ? {} : { text: around(oneLine(text), words) }) };
  }
}

interface Best {
  readonly line: number;
  /** 0 if the name is the words, 1 if it has them, and 2 for the text. */
  readonly rank: number;
  /** How many lines have all words. */
  readonly places: number;
}

function bestOf(lines: string, words: readonly string[]): Best | undefined {
  const [first = ""] = words;
  let best: { start: number; rank: number } | undefined;
  let places = 0;
  for (let found = lines.indexOf(first); found !== -1; ) {
    const start = lines.lastIndexOf("\n", found) + 1;
    const end = lines.indexOf("\n", found);
    const whole = lines.slice(start, end === -1 ? undefined : end);
    if (words.every((w) => whole.includes(w))) {
      places++;
      const name = whole.slice(0, whole.indexOf("\t"));
      const rank = name === words.join(" ") ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
      if (best === undefined || rank < best.rank) best = { start, rank };
    }
    if (end === -1) break;
    found = lines.indexOf(first, end);
  }
  if (best === undefined) return undefined;
  let line = 0;
  for (let n = lines.indexOf("\n"); n !== -1 && n < best.start; n = lines.indexOf("\n", n + 1)) line++;
  return { line, rank: best.rank, places };
}

function stepsOf(way: Way | undefined): string[] {
  const steps: string[] = [];
  for (let w = way; w !== undefined; w = w.up) steps.push(w.step);
  return steps.reverse();
}

const oneLine = (text: string) => text.replace(/\s+/g, " ");

function textOf(schema: DocsSchema): string {
  const own = [schema.about, ...(schema.values ?? []), schema.example].filter((t) => t !== undefined).join(" ");
  return schema.items === undefined ? own : `${own} ${textOf(schema.items)}`;
}

function labelOf(step: string): string[] {
  const at = step.indexOf(":");
  const [kind, name] = at === -1 ? [step, ""] : [step.slice(0, at), step.slice(at + 1)];
  if (kind === "body") return ["Body"];
  if (kind === "response" || kind === "p") return [name];
  if (kind === "header") return [`header ${name}`];
  if (kind === "param") return [name.replace(":", " ")];
  return [];
}

function around(text: string, words: readonly string[]): string {
  const lower = text.toLowerCase();
  const at = Math.max(0, Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i !== -1), text.length));
  const [from, to] = [at > AROUND ? at - AROUND / 2 : 0, at + AROUND * 2];
  return `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`;
}
