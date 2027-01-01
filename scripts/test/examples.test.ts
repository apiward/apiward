import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { commandsOf, exampleNames, printed, readmeOf } from "../examples.ts";

describe("examples", () => {
  for (const name of exampleNames()) {
    it(`${name} prints what its page says`, () => {
      assert.ok(commandsOf(readmeOf(name)).length > 0, "a page has commands");
      assert.equal(readmeOf(name), printed(name), "after a wanted change, run: npm run examples");
    });
  }

  it("are all in the list of the guide", () => {
    const guide = readFileSync(new URL("../../docs/examples.md", import.meta.url), "utf8");
    assert.deepEqual([...guide.matchAll(/\]\(\.\.\/examples\/([\w-]+)\/README\.md\)/g)].map((m) => m[1]).sort(), exampleNames());
  });
});
