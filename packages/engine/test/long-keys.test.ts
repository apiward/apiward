import assert from "node:assert/strict";
import { it } from "node:test";
import { LongKeys } from "../src/long-keys.ts";
import { cpuTime, within } from "./cpu-time.ts";

it("the same text has the same key, and others have others", () => {
  const keys = new LongKeys();
  const texts = [0, 1, 8191, 8192, 8193, 16_384, 16_385, 40_000].flatMap((n) => ["a".repeat(n), `${"a".repeat(n)}b`, `b${"a".repeat(n)}`]);
  texts.push("0", "1", "-1 a"); // look like a number or a block
  const different = new Set(texts);
  assert.equal(new Set([...different].map((t) => keys.of(t))).size, different.size);
  for (const t of texts) assert.equal(keys.of(t), keys.of(`${t} `.slice(0, -1)));
});

it("many long texts of the same length", () => {
  const long = "a".repeat(50_000);
  const texts = Array.from({ length: 2000 }, (_, i) => `${long}${1000 + i}`);
  const start = cpuTime();
  const keys = new LongKeys();
  assert.equal(new Set(texts.map((t) => keys.of(t))).size, texts.length);
  within(cpuTime() - start, 3000);
});
