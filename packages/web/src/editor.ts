/** The text box with collapsed blocks. Places are offsets and lines of the whole text, as in the file. */
import { Folding, type Edit } from "./folding.ts";

/** An edit that can be taken back: `removed` was where `text` is now. */
interface Done {
  readonly start: number;
  readonly removed: string;
  readonly text: string;
  readonly at: number;
}
/** Characters to keep for undo. */
const MOST_UNDO = 50_000_000;
const PAUSE = 1000;

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export class Editor {
  private readonly box: HTMLTextAreaElement;
  private readonly changed: () => void;
  readonly folding = new Folding();
  private undone: Done[] = [];
  private done: Done[] = [];
  /** Blocks that were collapsed in files that aren't shown now. */
  private readonly others = new Map<string, { readonly text: string; readonly folded: readonly number[] }>();
  private name = "";
  /** In the box, before the edit that is going on. */
  private selected = { start: 0, end: 0 };
  private readonly opened: () => void;

  /** `changed`: after each edit by a person. `opened`: after a block opened without one. */
  constructor(box: HTMLTextAreaElement, changed: () => void, opened: () => void) {
    this.box = box;
    this.opened = opened;
    this.changed = changed;
    // While somebody composes a character, the box can't be written. Then all of it is one edit
    box.addEventListener("input", (e) => {
      if (!(e instanceof InputEvent)) this.input();
      else if (!e.isComposing) this.input(box.selectionEnd);
    });
    box.addEventListener("compositionend", () => this.input(box.selectionEnd));
    box.addEventListener("beforeinput", (e) => {
      if (!e.isComposing) this.selected = { start: box.selectionStart, end: box.selectionEnd };
      if (e.inputType !== "historyUndo" && e.inputType !== "historyRedo") return;
      e.preventDefault();
      e.inputType === "historyUndo" ? this.undo() : this.redo();
    });
    box.addEventListener("keydown", (e) => {
      if (!(IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && (IS_MAC || key !== "y")) return;
      // The browser's own one doesn't know what is collapsed
      e.preventDefault();
      key === "y" || e.shiftKey ? this.redo() : this.undo();
    });
    box.addEventListener("compositionstart", () => {
      this.selected = { start: box.selectionStart, end: box.selectionEnd };
    });
    for (const type of ["copy", "cut"] as const) box.addEventListener(type, (e) => this.copy(e, type === "cut"));
  }

  get text(): string {
    return this.folding.text;
  }
  /** Where the cursor is, or the start of the selection. */
  get cursor(): number {
    return this.folding.toText(this.box.selectionStart);
  }

  /** Another text, or the same one of another file. The cursor is at its start, and not at its end as the browser has it. */
  set(name: string, text: string): void {
    const cursor = name === this.name ? this.cursor : 0;
    this.others.set(this.name, { text: this.text, folded: this.folding.folded });
    const before = name === this.name ? undefined : this.others.get(name);
    this.name = name;
    this.done = [];
    this.undone = [];
    this.folding.set(text.replace(/\r\n?/g, "\n"));
    if (before?.text === this.text) this.folding.fold(before.folded);
    this.show();
    const at = this.folding.toView(Math.min(cursor, this.text.length));
    this.box.setSelectionRange(at, at);
  }

  select(start: number, end = start): void {
    this.reveal(this.folding.lineAt(start), this.folding.lineAt(end));
    this.box.setSelectionRange(this.folding.toView(start), this.folding.toView(end));
  }

  get selection(): { readonly start: number; readonly end: number } {
    return this.folding.range(this.box.selectionStart, this.box.selectionEnd);
  }

  /** As if somebody wrote it. */
  replace(edit: Edit): void {
    this.remember(edit);
    this.apply(edit, edit.start + edit.text.length);
  }

  undo(): void {
    const last = this.box.readOnly ? undefined : this.done.pop();
    if (last === undefined) return;
    this.undone.push(last);
    this.apply({ start: last.start, end: last.start + last.text.length, text: last.removed }, last.start + last.removed.length);
  }
  redo(): void {
    const last = this.box.readOnly ? undefined : this.undone.pop();
    if (last === undefined) return;
    this.done.push(last);
    this.apply({ start: last.start, end: last.start + last.removed.length, text: last.text }, last.start + last.text.length);
  }

  /** Collapses or opens blocks. The cursor stays, or goes to the line that is left. */
  fold(change: (folding: Folding) => void): void {
    const [start, end] = [this.cursor, this.folding.toText(this.box.selectionEnd)];
    change(this.folding);
    this.show();
    this.box.setSelectionRange(this.folding.toView(start), this.folding.toView(end));
  }

  private reveal(...lines: number[]): void {
    // Each of them, also if the first was hidden
    if (lines.filter((line) => this.folding.reveal(line)).length > 0) this.show();
  }

  private show(): void {
    if (this.box.value === this.folding.view) return;
    const { scrollTop, scrollLeft } = this.box;
    this.box.value = this.folding.view;
    this.box.scrollTo(scrollLeft, scrollTop);
  }

  private apply(edit: Edit, cursor: number): void {
    this.folding.edit(edit);
    this.show();
    this.select(cursor);
    this.changed();
  }

  /** `caret`: only if a person did it. */
  private input(caret?: number): void {
    const edit = this.folding.editOf(this.box.value, caret, caret === undefined ? undefined : this.selected);
    this.selected = { start: 0, end: 0 };
    if (edit === undefined) {
      // One more key press would have deleted a whole block that nobody sees
      const at = this.folding.toText(this.box.selectionEnd);
      this.folding.open([this.folding.lineAt(at)]);
      this.show();
      this.select(at);
      return this.opened();
    }
    if (edit.start === edit.end && edit.text === "") return;
    this.remember(edit);
    this.folding.edit(edit);
    if (this.box.value !== this.folding.view) {
      this.show();
      this.select(edit.start + edit.text.length);
    }
    this.changed();
  }

  private remember({ start, end, text }: Edit): void {
    const removed = this.text.slice(start, end);
    const at = Date.now();
    const last = this.done.at(-1);
    this.undone = [];
    if (last !== undefined && at - last.at < PAUSE && !/\n/.test(text + removed + last.text)) {
      // Letters that are written or deleted one after the other are taken back together
      if (removed === "" && text.length === 1 && last.removed === "" && start === last.start + last.text.length) return void (this.done[this.done.length - 1] = { ...last, text: last.text + text, at });
      if (text === "" && removed.length === 1 && last.text === "" && end === last.start) return void (this.done[this.done.length - 1] = { start, removed: removed + last.removed, text: "", at });
    }
    this.done.push({ start, removed, text, at });
    let size = this.done.reduce((n, d) => n + d.removed.length + d.text.length, 0);
    while (size > MOST_UNDO || this.done.length > 1000) {
      const first = this.done.shift() as Done;
      size -= first.removed.length + first.text.length;
    }
  }

  private copy(e: ClipboardEvent, isCut: boolean): void {
    const { selectionStart, selectionEnd } = this.box;
    const { start, end } = this.folding.range(selectionStart, selectionEnd);
    // The box can do it if nothing is hidden in it
    if (end - start === selectionEnd - selectionStart || e.clipboardData === null) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", this.text.slice(start, end));
    if (isCut && !this.box.readOnly) this.replace({ start, end, text: "" });
  }
}
