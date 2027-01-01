import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { outdated } from "../deprecate.ts";

const published = (latest: string, versions: readonly string[], warned: Record<string, string> = {}) => ({
  "dist-tags": { latest },
  versions: Object.fromEntries(versions.map((v) => [v, v in warned ? { deprecated: warned[v]! } : {}])),
});

describe("old versions on npm", () => {
  it("are those before the last 5 minor releases, as SECURITY.md says", () => {
    const all = ["0.0.0-stage", "0.9.0", "0.70.0", "0.70.3", "0.71.0", "0.74.0", "0.75.0", "0.75.1"];
    assert.deepEqual(outdated(published("0.75.0", all)), ["0.0.0-stage", "0.9.0", "0.70.0", "0.70.3"]);
    assert.deepEqual(outdated(published("0.75.1", all)), ["0.0.0-stage", "0.9.0", "0.70.0", "0.70.3"]);
    assert.match(readFileSync(new URL("../../SECURITY.md", import.meta.url), "utf8"), /The 4 minor releases before it/);
  });

  it("keep a warning that they have", () => {
    assert.deepEqual(outdated(published("0.75.0", ["0.1.0", "0.2.0"], { "0.1.0": "It deletes files" })), ["0.2.0"]);
  });

  it("are none when there are few, and never the newest or a later one", () => {
    assert.deepEqual(outdated(published("0.4.0", ["0.0.1", "0.4.0"])), []);
  });

  it("are those of an earlier major version once there are 5 newer minor releases", () => {
    const all = ["0.1.0", "0.99.0", "1.0.0", "1.1.0", "1.5.0", "2.0.0-rc.1"];
    assert.deepEqual(outdated(published("1.4.0", all)), []);
    assert.deepEqual(outdated(published("1.5.0", all)), ["0.1.0", "0.99.0", "1.0.0"]);
  });
});
