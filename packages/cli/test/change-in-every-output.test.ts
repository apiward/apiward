/** Each output of a comparison is written on its own. This says which detail of a change each one shows, so that a new one isn't forgotten. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderChangelog, type Change, type DiffResult } from "@apiward/engine";
import { formatDiffJunit, formatDiffText } from "../src/diff.ts";
import { changeDiagnostic } from "../src/lsp/server.ts";
import { changeFor } from "../src/mcp/tools.ts";
import { diffReport } from "../src/serve/operations.ts";

const place = { uri: "in-after.yaml", pointer: "/after", start: { line: 41, column: 7 }, end: { line: 41, column: 9 } };
const change = {
  kind: "a-kind", class: "breaking", direction: "input", message: "A message", subject: "a subject", group: "GET /group", why: "A why", instead: "Another way", fails: true,
  before: { ...place, uri: "in-before.yaml" }, after: place,
  acknowledged: { reason: "accepted because" }, expired: { reason: "accepted before", expires: "2026-01-31" }, usedBy: ["GET /used"],
  text: { before: "old text", after: "new text" }, details: { field: "a-field", before: 1, after: 2 }, trace: { operations: [], more: 0 } as unknown as Change["trace"], observed: { requests: 12345 } as unknown as Change["observed"],
} as unknown as Change;
const resultOf = (c: Change): DiffResult => ({ lineage: "same", changes: [c], summary: { breaking: 1, risky: 0, safe: 0, acknowledged: 0, failing: 1 }, toolErrors: [] }) as unknown as DiffResult;

const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
const OUTPUTS: Readonly<Record<string, (c: Change) => string>> = {
  text: (c) => formatDiffText([{ api: "a", result: resultOf(c) }], { showSafe: true }),
  junit: (c) => formatDiffJunit([{ api: "a", result: resultOf(c) }]),
  markdown: (c) => renderChangelog(resultOf(c), {}),
  editor: (c) => JSON.stringify(changeDiagnostic([c], range, "main", "a")),
  mcp: (c) => JSON.stringify(changeFor("a", c, (uri) => uri)),
  service: (c) => JSON.stringify(diffReport(resultOf(c))),
};

/** What to look for, and the outputs that leave it out on purpose. A new detail of a change doesn't compile until it is here. */
const DETAILS: { readonly [K in keyof Required<Change>]: readonly [shown: string, ...without: string[]] | "not shown" } = {
  kind: ["a-kind", "markdown"],
  message: ["A message"],
  subject: ["a subject", "markdown"],
  // Said once for each kind, or in the guide
  why: ["A why", "text", "junit", "markdown"],
  instead: ["Another way", "markdown"],
  // The editor marks the place
  after: ["in-after.yaml", "markdown", "editor"],
  acknowledged: ["accepted because", "editor"],
  expired: ["accepted before"],
  usedBy: ["GET /used"],
  text: ["old text", "text", "junit", "markdown", "editor", "mcp"],
  details: ["a-field", "text", "junit", "markdown", "editor", "mcp"],
  group: ["GET /group", "text", "junit", "editor", "mcp", "service"],
  // Shown in a way of their own, with tests of their own
  class: "not shown", fails: "not shown", before: "not shown", observed: "not shown", direction: "not shown", trace: "not shown",
};

it("shows each detail of a change in every output, or leaves it out on purpose", () => {
  const { observed: _, ...c } = change as Change & { observed: unknown };
  // One that fails isn't accepted: two changes
  const { acknowledged, expired, ...both } = c as Change;
  const cases = [{ ...both, fails: false, acknowledged }, { ...both, expired }] as readonly Change[];
  const outputs = Object.entries(OUTPUTS).map(([name, show]) => [name, cases.map(show).join("\n")] as const);
  for (const [detail, how] of Object.entries(DETAILS)) {
    if (how === "not shown") continue;
    const [text, ...without] = how;
    assert.deepEqual(outputs.filter(([, output]) => !output.includes(text)).map(([name]) => name).sort(), [...without].sort(), detail);
  }
});
