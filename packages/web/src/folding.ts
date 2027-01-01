/**
 * A text with blocks that are collapsed, for a text box, which can't hide lines: it has the view, with only the lines
 * that are shown. Lines count from 1, as in the file. Blocks follow from the indentation alone, so that they also work
 * in YAML, JSON and GraphQL with mistakes.
 */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** What the view shows without a gap. */
interface Part {
  /** In the view. */
  readonly at: number;
  /** In the text. */
  readonly start: number;
  readonly end: number;
  readonly firstLine: number;
  readonly firstRow: number;
}

/** These hold what people look for, so "collapse all" leaves them open. */
const CONTAINERS = /^["']?(?:paths|webhooks|components|definitions|parameters|responses|securityDefinitions)["']?\s*:/;
const METHODS = /^["']?(?:get|put|post|delete|options|head|patch|trace|query)["']?\s*:/;

const NOTHING = { start: 0, end: 0 };

export class Folding {
  private full = "";
  /** Where each line starts. */
  private starts: number[] = [0];
  /** The last hidden line, by the line of the block that stays. Blocks inside others can be in it too. */
  private folds = new Map<number, number>();
  private parts: Part[] = [];
  view = "";
  /** The lines of the view. */
  rows = 1;

  constructor(text = "") {
    this.set(text);
  }

  get text(): string {
    return this.full;
  }
  get lines(): number {
    return this.starts.length;
  }
  /** The lines of collapsed blocks. */
  get folded(): readonly number[] {
    return [...this.folds.keys()];
  }
  /** How many lines the block at a line hides; 0 if it is open. */
  hiddenAt(line: number): number {
    return (this.folds.get(line) ?? line) - line;
  }

  set(text: string, folded: readonly number[] = []): void {
    this.full = text;
    this.index();
    this.folds = new Map();
    this.fold(folded);
  }

  /** Changes the text. A block that was changed, or that isn't one any more, is open afterwards. Its first line can change. */
  edit({ start, end, text }: Edit): void {
    const places = [...this.folds].map(([line, to]) => ({ line, to, start: this.startOf(line), end: this.endOfLine(line), after: this.endOfLine(to) }));
    const before = this.lines;
    this.full = this.full.slice(0, start) + text + this.full.slice(end);
    this.index();
    const moved = this.lines - before;
    this.folds = new Map();
    for (const p of places) {
      const by = end <= p.start ? moved : 0;
      const isSame = end <= p.start || start > p.after || (moved === 0 && start >= p.start && end <= p.end);
      if (isSame && this.endOf(p.line + by) === p.to + by) this.folds.set(p.line + by, p.to + by);
    }
    this.layOut();
  }

  isBlock(line: number): boolean {
    return this.endOf(line, true) !== undefined;
  }
  /** The last line of the block that starts at a line; undefined if none does. `isAny`: one of its lines is enough. */
  endOf(line: number, isAny = false): number | undefined {
    const own = this.depth(line);
    if (own === undefined || this.full.charAt(this.startOf(line) + own) === "#") return undefined;
    const isList = (n: number) => this.full.startsWith("-", this.startOf(n) + own) && /^-\s/.test(this.full.slice(this.startOf(n) + own, this.startOf(n) + own + 2));
    // YAML can have the dashes of a list under the key
    const hasDashes = !isList(line) && /:\s*(?:#.*)?$/.test(this.lineText(line).slice(-200));
    let end: number | undefined;
    for (let n = line + 1; n <= this.lines && !(isAny && end !== undefined); n++) {
      const depth = this.depth(n);
      if (depth === undefined) continue; // blank
      if (depth > own || (depth === own && hasDashes && isList(n))) end = n;
      // A comment can be anywhere. It belongs to the block if more of it comes after
      else if (this.full.charAt(this.startOf(n) + depth) !== "#") break;
    }
    return end;
  }

  /** Collapses the blocks that start at these lines. */
  fold(lines: Iterable<number>): void {
    for (const line of lines) {
      const end = this.endOf(line);
      if (end !== undefined) this.folds.set(line, end);
    }
    this.layOut();
  }
  open(lines: Iterable<number>): void {
    for (const line of lines) this.folds.delete(line);
    this.layOut();
  }
  openAll(): void {
    this.folds.clear();
    this.layOut();
  }
  /** Opens what hides a line. */
  reveal(line: number): boolean {
    const hiding = [...this.folds].filter(([from, to]) => line > from && line <= to).map(([from]) => from);
    if (hiding.length > 0) this.open(hiding);
    return hiding.length > 0;
  }

  /** Paths, operations, components, types, and the other parts of the file. */
  foldAll(): void {
    /** The blocks around a line. */
    const around: { readonly end: number; readonly kind: "root" | "paths" | "components" | "container" | "item" }[] = [];
    const lines: number[] = [];
    let next = 1;
    while (next <= this.lines) {
      const n = next++;
      while ((around.at(-1)?.end ?? Infinity) < n) around.pop();
      const parent = around.at(-1);
      const depth = this.depth(n);
      // Only the blocks right in it
      if (depth === undefined) continue;
      const text = this.full.slice(this.startOf(n) + depth, this.startOf(n) + depth + 100);
      const isTop = parent === undefined || parent.kind === "root";
      if (parent?.kind === "item" && !METHODS.test(text)) continue;
      const end = this.endOf(n);
      if (end === undefined) continue;
      if (parent === undefined && /^\{\s*$/.test(this.lineText(n))) around.push({ end, kind: "root" });
      else if (isTop && CONTAINERS.test(text)) around.push({ end, kind: /^["']?components/.test(text) ? "components" : /^["']?(?:paths|webhooks)/.test(text) ? "paths" : "container" });
      else if (parent?.kind === "components") around.push({ end, kind: "container" });
      else {
        lines.push(n);
        if (parent?.kind === "paths") around.push({ end, kind: "item" });
        else next = end + 1;
      }
    }
    this.fold(lines);
  }

  /** The nearest block around a line, or at it. */
  blockAt(line: number): number | undefined {
    if (this.isBlock(line)) return line;
    let depth = this.depth(line) ?? Infinity;
    for (let n = line - 1; n > 0 && depth > 0; n--) {
      const d = this.depth(n);
      if (d === undefined || d > depth || (d === depth && !/^\s*-/.test(this.lineText(line)))) continue;
      if ((this.endOf(n) ?? 0) >= line) return n;
      depth = Math.min(depth, d);
    }
    return undefined;
  }

  // ---------- places ----------
  startOf(line: number): number {
    return this.starts[Math.min(Math.max(line, 1), this.lines) - 1] as number;
  }
  lineAt(offset: number): number {
    return last(this.starts, (s) => s <= offset) + 1;
  }
  /** A line without its end. */
  lineText(line: number): string {
    return this.full.slice(this.startOf(line), this.endOfLine(line));
  }
  private endOfLine(line: number): number {
    return line < this.lines ? this.startOf(line + 1) - 1 : this.full.length;
  }
  /** In the view, from 0. A hidden line has the row of its block. */
  rowOf(line: number): number {
    const i = last(this.parts, (p) => p.firstLine <= line);
    const part = this.parts[i] as Part;
    const next = this.parts[i + 1];
    return Math.min(part.firstRow + line - part.firstLine, next === undefined ? Infinity : next.firstRow - 1);
  }
  lineOf(row: number): number {
    const part = this.parts[last(this.parts, (p) => p.firstRow <= row)] as Part;
    return part.firstLine + row - part.firstRow;
  }
  /** From the view to the text. What comes after a collapsed block is after all of it. */
  toText(offset: number): number {
    const part = this.parts[last(this.parts, (p) => p.at <= offset)] as Part;
    return part.start + offset - part.at;
  }
  /** From the text to the view. A hidden place is at the end of the line of its block. */
  toView(offset: number): number {
    const i = last(this.parts, (p) => p.start <= offset);
    const part = this.parts[i] as Part;
    const isShown = offset < part.end || (i === this.parts.length - 1 && offset === part.end);
    return part.at + (isShown ? offset : this.endOfLine(this.lineAt(part.end - 1))) - part.start;
  }
  /** What is selected in the view. With all of the last line, also what is hidden after it. */
  range(start: number, end: number): { readonly start: number; readonly end: number } {
    const part = this.parts.at(-1) as Part;
    const isAll = start < end && end === this.view.length && this.toText(start) <= this.startOf(this.lineAt(part.end));
    return { start: this.toText(start), end: isAll ? this.full.length : this.toText(end) };
  }

  /**
   * What an edit of the view is in the text. `caret` is where the cursor is after it, which tells equal lines apart;
   * without it, the smallest difference is taken. `selected` is what was selected in the view before: all of that was
   * replaced, also if the new text has the same first lines. Undefined: only the end of a collapsed line was deleted, which would take all of the
   * block with it.
   */
  editOf(view: string, caret?: number, selected: { readonly start: number; readonly end: number } = NOTHING): Edit | undefined {
    const old = this.view;
    const after = view.length - (old.length - selected.end);
    if (selected.start < selected.end && after >= selected.start && view.startsWith(old.slice(0, selected.start)) && view.endsWith(old.slice(selected.end))) {
      return this.editAt(selected.start, selected.end, view.slice(selected.start, after));
    }
    const most = Math.min(old.length, view.length);
    let end = 0;
    const limit = caret === undefined ? most : Math.min(most, view.length - caret);
    while (end < limit && old.charCodeAt(old.length - 1 - end) === view.charCodeAt(view.length - 1 - end)) end++;
    let start = 0;
    while (start < most - end && old.charCodeAt(start) === view.charCodeAt(start)) start++;
    return this.editAt(start, old.length - end, view.slice(start, view.length - end));
  }
  private editAt(from: number, to: number, text: string): Edit | undefined {
    const { start, end } = this.range(from, to);
    return to - from === 1 && text === "" && end - start > 1 ? undefined : { start, end, text };
  }

  // ---------- inside ----------
  private index(): void {
    this.starts = [0];
    for (let i = this.full.indexOf("\n"); i !== -1; i = this.full.indexOf("\n", i + 1)) this.starts.push(i + 1);
  }

  /** How far a line is indented; undefined for a blank one. */
  private depth(line: number): number | undefined {
    const start = this.startOf(line);
    for (let i = start; i < this.full.length; i++) {
      const c = this.full.charCodeAt(i);
      if (c === 10) return undefined;
      if (c !== 32 && c !== 9 && c !== 13) return i - start;
    }
    return undefined;
  }

  private layOut(): void {
    const parts: Part[] = [];
    const texts: string[] = [];
    let [at, line, row] = [0, 1, 0];
    const add = (to: number) => {
      // Without a line after the block, its first line is the last one
      const end = to === this.lines ? this.full.length : this.folds.get(to) === this.lines ? this.endOfLine(to) : this.startOf(to + 1);
      const start = this.startOf(line);
      parts.push({ at, start, end, firstLine: line, firstRow: row });
      texts.push(this.full.slice(start, end));
      at += end - start;
      row += to - line + 1;
    };
    for (const [from, to] of [...this.folds].sort(([a], [b]) => a - b)) {
      if (from < line) continue; // in another one
      add(from);
      line = to + 1;
    }
    if (line <= this.lines) add(this.lines);
    this.parts = parts;
    this.rows = row;
    this.view = texts.join("");
  }
}

/** The last one that fits, where all before it do too. */
function last<T>(list: readonly T[], fits: (item: T) => boolean): number {
  let [low, high] = [0, list.length - 1];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(list[middle] as T)) low = middle;
    else high = middle - 1;
  }
  return low;
}
