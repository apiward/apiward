import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { filesMatching, patternProblem } from "../src/attest/patterns.ts";
import { cpuTime, within } from "./slow-input.ts";

const dir = mkdtempSync(join(tmpdir(), "apiward-slow-attest-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A manifest can come from anywhere, and so can its patterns. */
describe("hostile patterns in a manifest", () => {
  it("take no longer than their length", async () => {
    writeFileSync(join(dir, "a".repeat(200)), "");
    const hostile = [`${"*a".repeat(1500)}{b,c,d,e,f,g,h,i,j,k}`, `{${Array.from({ length: 150 }, (_, i) => `${"*a".repeat(8)}${i}`).join()}}`, `${"**/".repeat(1000)}b`, `${"[a-z]*".repeat(500)}b`];
    const start = cpuTime();
    for (const pattern of hostile) {
      assert.equal(patternProblem(pattern), undefined);
      assert.deepEqual(await filesMatching(dir, dir, [pattern]), []);
    }
    for (const pattern of ["{a,b}".repeat(800), "{".repeat(4000), `${"{".repeat(1300)}a${",b}".repeat(1300)}`, "[".repeat(4000)]) assert.notEqual(patternProblem(pattern), undefined);
    const ms = cpuTime() - start;
    within(ms, 2000);
  });
});
