// Real-world schemas: vendored small ones always run; large pinned ones
// (bench/schemas.json) run when fetched with `node packages/format-graphql/bench/fetch-schemas.ts`.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { check, classify } from "@apiward/engine";
import { GRAPHQL_CHANGE_KINDS, graphqlPack, parseGraphql } from "../src/index.ts";
import { fileHost } from "../../engine/test/file-host.ts";

const VENDOR = new URL("../../../vendor/", import.meta.url);
const BENCH = new URL("../bench/", import.meta.url);

describe("graphql corpus: vendored schemas", () => {
  it("parses every construct of the graphql-js kitchen sink", () => {
    const uri = new URL("graphql-js-kitchen-sink/kitchen-sink.graphql", VENDOR).href;
    const r = parseGraphql(readFileSync(new URL(uri), "utf8"), uri);
    assert.deepEqual(r.diagnostics, []);
    assert.ok(r.doc);
  });

  it("SWAPI has no issues", async () => {
    const result = await check([{ id: "swapi", files: [new URL("graphql-swapi/schema.graphql", VENDOR).href] }], { host: fileHost, packs: [graphqlPack] });
    assert.deepEqual(result.issues.map((i) => i.message), []);
  });
});

const manifest = JSON.parse(readFileSync(new URL("schemas.json", BENCH), "utf8")) as {
  schemas: { id: string; expect: { issues: string[] } }[];
};
const fileOf = (id: string) => new URL(`schemas/${id}.graphql`, BENCH);
const fetched = manifest.schemas.every((s) => existsSync(fileOf(s.id)));

describe("graphql corpus: large public schemas", { skip: fetched ? false : "run bench/fetch-schemas.ts first" }, () => {
  for (const s of manifest.schemas) {
    it(`${s.id}: expected findings only`, async () => {
      const result = await check([{ id: s.id, files: [fileOf(s.id).href] }], { host: fileHost, packs: [graphqlPack] });
      assert.deepEqual(result.issues.map((i) => i.ruleId), s.expect.issues, result.issues.map((i) => i.message).join("\n"));
    });
  }

  it("diff of GitHub v15.26.1 → v16.0.0 finds the major version's breaking changes", async () => {
    const before = await graphqlPack.assembleFiles!([fileOf("github-v15.26.1").href], fileHost);
    const after = await graphqlPack.assembleFiles!([fileOf("github-v16.0.0").href], fileHost);
    const changes = graphqlPack.diff!.diff({ before, after, beforeVersion: "2025", afterVersion: "2025" });
    const breaking = changes.filter((c) => classify(GRAPHQL_CHANGE_KINDS.find((k) => k.id === c.kind)!, c.direction) === "breaking");
    assert.ok(changes.length > 1000);
    assert.ok(breaking.some((c) => c.kind === "type-removed" && c.subject === "AnnouncementBannerI"));
    assert.ok(breaking.some((c) => c.kind === "field-removed" && c.subject === "Enterprise.announcement"));
    assert.ok(breaking.every((c) => c.before !== undefined), "breaking changes point at the base revision");
  });
});
