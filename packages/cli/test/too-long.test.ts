import assert from "node:assert/strict";
import { it } from "node:test";
import { isTooLong } from "../src/too-long.ts";

it("knows Node's error for a text that is too long, and no other", () => {
  const thrown = (run: () => unknown): unknown => {
    try {
      run();
    } catch (err) {
      return err;
    }
    return undefined;
  };
  // Each fails before it takes the memory
  assert.ok(isTooLong(thrown(() => "a".repeat(2 ** 30))));
  const half = "a".repeat(2 ** 28);
  assert.ok(isTooLong(thrown(() => [half, half, half].join(""))));
  assert.ok(!isTooLong(thrown(() => new Array(-1))));
  assert.ok(!isTooLong(new Error("Invalid string length")));
  assert.ok(!isTooLong(undefined));
});
