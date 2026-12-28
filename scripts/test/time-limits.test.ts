/** Time limits in tests go through `within`, which finds the ones without enough room for GitHub before a push. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { within } from "../../packages/engine/test/cpu-time.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

describe("time limits in tests", () => {
  it("allow a fifth here, and all of it on GitHub", (t) => {
    const before = process.env["CI"];
    t.after(() => (before === undefined ? delete process.env["CI"] : (process.env["CI"] = before)));
    delete process.env["CI"];
    within(199, 1000);
    assert.throws(() => within(200, 1000, "a circle"), /^AssertionError.*a circle: 200 ms\. The limit of 1000 is for GitHub.*allow more than 2000/s);
    process.env["CI"] = "true";
    within(999, 1000);
    assert.throws(() => within(1000, 1000, "a circle"), /a circle: 1000 ms of 1000/);
  });

  it("are checked in one way", () => {
    const own: string[] = [];
    for (const dir of [...readdirSync(`${ROOT}packages`).map((p) => `packages/${p}/test`), "action/test"]) {
      let files: string[];
      try {
        files = readdirSync(ROOT + dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && f !== "cpu-time.ts");
      } catch {
        continue; // no tests
      }
      for (const f of files) {
        readFileSync(`${ROOT}${dir}/${f}`, "utf8").split("\n").forEach((line, i) => {
          if (/assert[.\w]*\((?:cpuTime\(\)|[\w.]*\bms\b)[^<]*</.test(line)) own.push(`${dir}/${f}:${i + 1}`);
        });
      }
    }
    assert.deepEqual(own, [], "use within(ms, most) from packages/engine/test/cpu-time.ts");
  });
});
