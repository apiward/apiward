import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { quick } from "../../cli/test/slow-input.ts";
import { Folding } from "../src/folding.ts";

const YAML = `openapi: 3.1.0
info:
  title: A
tags:
- name: one
  description: two
# A note
- name: three
paths:
  /a:
    parameters: []
    get:
      summary: x

      responses: {}
    post:
      summary: y
  /b:
    get:
      summary: z
components:
  schemas:
    Pet:
      type: object
    Dog:
      type: object
`;
const rows = (f: Folding) => f.view.split("\n");

describe("collapsed blocks in the editor", () => {
  it("finds blocks by their indentation", () => {
    const f = new Folding(YAML);
    assert.deepEqual([1, 2, 4, 5, 7, 8, 9, 10, 12, 18].map((n) => f.endOf(n)), [undefined, 3, 8, 6, undefined, undefined, 20, 17, 15, 20]);
    assert.equal(new Folding("a:\n  b: [").endOf(1), 2);
    assert.equal(new Folding('{\n  "a": {\n    "b": 1\n  }\n}').endOf(2), 3);
    assert.equal(new Folding('type A {\n  """\n  x\n  """\n  b: Int\n}\n').endOf(1), 5);
    assert.deepEqual([6, 13, 16, 1].map((n) => f.blockAt(n)), [5, 12, 16, undefined]);
  });

  it("collapses all so that the structure is left", () => {
    const f = new Folding(YAML);
    f.foldAll();
    assert.deepEqual(rows(f), ["openapi: 3.1.0", "info:", "tags:", "paths:", "  /a:", "  /b:", "components:", "  schemas:", "    Pet:", "    Dog:", ""]);
    f.open([10]);
    assert.deepEqual(rows(f).slice(3, 9), ["paths:", "  /a:", "    parameters: []", "    get:", "    post:", "  /b:"]);
    f.openAll();
    assert.equal(f.view, YAML);
    const json = new Folding(JSON.stringify({ openapi: "3.1.0", info: { title: "A" }, paths: { "/a": { get: { summary: "x" } } }, components: { schemas: { Pet: { type: "object" } } } }, null, 2));
    json.foldAll();
    assert.deepEqual(rows(json), ["{", '  "openapi": "3.1.0",', '  "info": {', "  },", '  "paths": {', '    "/a": {', "    }", "  },", '  "components": {', '    "schemas": {', '      "Pet": {', "      }", "    }", "  }", "}"]);
    const graphql = new Folding("type A {\n  a: Int\n}\n\nenum B {\n  C\n}\n");
    graphql.foldAll();
    assert.deepEqual(rows(graphql), ["type A {", "}", "", "enum B {", "}", ""]);
  });

  it("knows each place in both", () => {
    const f = new Folding(YAML);
    f.fold([2, 10, 12]);
    for (let n = 1; n < f.lines; n++) {
      const isHidden = n === 3 || (n > 10 && n <= 17);
      const line = isHidden ? (n === 3 ? 2 : 10) : n;
      assert.equal(f.lineOf(f.rowOf(n)), line);
      assert.equal(rows(f)[f.rowOf(n)], f.lineText(line));
      if (!isHidden) assert.equal(f.toText(f.toView(f.startOf(n) + 1)), f.startOf(n) + 1);
      else assert.equal(f.toView(f.startOf(n) + 1), f.toView(f.startOf(line)) + f.lineText(line).length);
    }
    assert.ok(f.reveal(14));
    assert.deepEqual(f.folded, [2]);
    assert.ok(!f.reveal(14));
  });

  it("keeps what is hidden when somebody writes, copies or deletes", () => {
    const f = new Folding(YAML);
    f.fold([10]);
    const type = (from: string, to: string) => {
      const at = f.view.indexOf(from);
      const edit = f.editOf(f.view.slice(0, at) + to + f.view.slice(at + from.length), at + to.length);
      if (edit !== undefined) f.edit(edit);
      return edit;
    };
    type("title: A", "title: A\n  version: 1");
    assert.deepEqual(f.folded, [11]);
    type("/a:", "/abc:");
    assert.deepEqual(f.folded, [11]);
    // Only the end of the line: that would take what is hidden
    assert.equal(type("/abc:\n", "/abc:"), undefined);
    // With a new line in it, the block is open
    type("/abc:", "/abc:\n    summary: s");
    assert.deepEqual(f.folded, []);
    assert.equal(f.text, YAML.replace("title: A", "title: A\n  version: 1").replace("/a:", "/abc:\n    summary: s"));
    // All of a line is all of its block
    f.set(YAML, [10]);
    type("  /a:\n", "");
    assert.ok(!f.text.includes("summary: x") && f.text.includes("/b:"));
    // The last line, with no end
    f.set("a: 1\nb:\n  c: 1", [2]);
    assert.deepEqual([f.view, f.rows, f.range(0, f.view.length), f.range(6, 7)], ["a: 1\nb:", 2, { start: 0, end: 14 }, { start: 6, end: 7 }]);
  });

  it("replaces all that was selected, also with a text that starts the same", () => {
    const f = new Folding("info:\n  title: A\npaths: {}\n");
    f.foldAll();
    const text = "info:\n  title: B\npaths: {}\n";
    f.edit(f.editOf(text, text.length, { start: 0, end: f.view.length })!);
    assert.equal(f.text, text);
  });

  it("tells equal lines apart by the cursor", () => {
    const f = new Folding("a:\n  b: 1\na:\n  b: 1\n");
    f.fold([1]);
    f.edit(f.editOf("a:\n  b: 1\n", 0)!);
    assert.equal(f.text, "a:\n  b: 1\n");
    assert.deepEqual(f.folded, []);
  });

  it("changes the text as a person would expect, whatever they do", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pieces = ["", "x", "\n", "  ", "a:", "a:\n  b: 1\n", "- c\n", "\n\n", "# d\n"];
    for (let round = 0; round < 300; round++) {
      const f = new Folding(Array.from({ length: random(25) }, () => `${" ".repeat(random(4))}${["a:", "b: 1", "- c", "- d:", "", "# e", "{", "}"][random(8)]}`).join("\n"));
      for (let step = 0; step < 25; step++) {
        const line = 1 + random(f.lines);
        if (random(3) === 0) random(2) === 0 ? f.fold([line]) : f.reveal(line);
        if (random(12) === 0) f.foldAll();
        const start = random(f.view.length + 1);
        const end = Math.min(f.view.length, start + random(3) * random(12));
        const text = pieces[random(pieces.length)]!;
        const view = f.view.slice(0, start) + text + f.view.slice(end);
        const at = f.range(start, end);
        const expected = f.text.slice(0, at.start) + text + f.text.slice(at.end);
        const before = f.text;
        const edit = f.editOf(view, start + text.length, { start, end });
        if (edit === undefined) {
          assert.ok(end - start - text.length === 1 && at.end - at.start > 1);
          continue;
        }
        f.edit(edit);
        assert.equal(f.text, expected, JSON.stringify({ before, view, start, end, text }));
        // Undone
        const copy = new Folding(f.text);
        copy.edit({ start: edit.start, end: edit.start + edit.text.length, text: before.slice(edit.start, edit.end) });
        assert.equal(copy.text, before);
        // What is shown are whole lines of the text
        const shown = f.view.split("\n");
        assert.equal(shown.length, f.rows);
        shown.forEach((row, i) => assert.equal(row, f.lineText(f.lineOf(i))));
        for (const n of f.folded) assert.ok(f.endOf(n) !== undefined);
      }
    }
  });

  it("is quick with a very long file", () => {
    const text = `paths:\n${Array.from({ length: 40_000 }, (_, i) => `  /a${i}:\n    get:\n      summary: x\n      description: y`).join("\n")}\n`;
    const f = new Folding(text);
    quick("collapse all", () => f.foldAll(), 2000);
    quick("an edit with 80,000 collapsed blocks", () => f.edit(f.editOf(`x${f.view}`, 1)!), 2000);
    for (const t of ["#\n".repeat(200_000), " ".repeat(400_000), `a:\n${"\n".repeat(200_000)}`, Array.from({ length: 2000 }, (_, i) => `${" ".repeat(i)}a:`).join("\n")]) quick("text made to be slow", () => new Folding(t).foldAll(), 2000);
  });
});
