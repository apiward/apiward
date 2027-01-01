import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkOptions, deprecation, nextVersion, setVersion } from "../release.ts";

describe("release script", () => {
  it("steps versions and accepts only higher explicit ones", () => {
    assert.equal(nextVersion("0.2.9", "patch"), "0.2.10");
    assert.equal(nextVersion("0.2.9", "minor"), "0.3.0");
    assert.equal(nextVersion("0.2.9", "major"), "1.0.0");
    assert.equal(nextVersion("1.0.0-rc.1", "patch"), "1.0.0");
    assert.equal(nextVersion("0.2.9", "1.0.0-rc.1"), "1.0.0-rc.1");
    assert.equal(nextVersion("1.0.0-rc.1", "1.0.0"), "1.0.0");
    for (const bad of ["0.2.9", "0.2.8", "0.2.9-rc.1", "v1", "latest"]) assert.throws(() => nextVersion("0.2.9", bad), bad);
  });

  it("says which versions are too old, as SECURITY.md has it", () => {
    assert.match(deprecation("0.75.0") ?? "", /^npm deprecate "apiward@<0\.71\.0" "[^"]+"$/);
    assert.match(deprecation("1.5.0") ?? "", /"apiward@<1\.1\.0"/);
    // Nothing more is too old after a patch or a test version, and right after 1.0.0
    for (const version of ["0.75.1", "0.76.0-rc.1", "0.4.0", "1.0.0", "1.4.0"]) assert.equal(deprecation(version), undefined, version);
    assert.match(readFileSync(new URL("../../SECURITY.md", import.meta.url), "utf8"), /The 4 minor releases before it/);
  });

  it("updates manifests always, and the release line in documents only when it changes", () => {
    const manifest = '{ "version": "0.2.2", "dependencies": { "@apiward/engine": "0.2.2" } }';
    assert.equal(setVersion("docs/embed.md", "npm/apiward@0.2/docs/a.js", "0.2.2", "0.3.0"), "npm/apiward@0.3/docs/a.js");
    assert.equal(setVersion("packages/cli/package.json", manifest, "0.2.2", "0.2.3"), manifest.replaceAll("0.2.2", "0.2.3"));
    assert.throws(() => setVersion("packages/cli/package.json", "{}", "0.2.2", "0.2.3"), /found no 0\.2\.2/);
    const readme = "**Status: 0.2.** uses: apiward/apiward/action@v0.2";
    assert.equal(setVersion("README.md", readme, "0.2.2", "0.2.3"), readme);
    assert.equal(setVersion("docs/gateways.md", "FROM ghcr.io/apiward/apiward:0.2\n", "0.2.2", "0.3.0"), "FROM ghcr.io/apiward/apiward:0.3\n");
    const embed = "npm/apiward@0.2/docs/ `@0.2` follows, `@0.2.0` is exact";
    assert.equal(setVersion("docs/embed.md", embed, "0.2.2", "0.3.0"), embed.replaceAll("0.2", "0.3"));
    const gitlab = '# .../apiward/v0.2/gitlab/apiward.yml\n    APIWARD_VERSION: "0.2"\n';
    assert.equal(setVersion("gitlab/apiward.yml", gitlab, "0.2.2", "0.3.0"), gitlab.replaceAll("0.2", "0.3"));
    assert.equal(setVersion("README.md", readme, "0.2.2", "0.3.0"), "**Status: 0.3.** uses: apiward/apiward/action@v0.3");
  });

  it("keeps the listing for the MCP registry at the version of the package", () => {
    const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
    const { version } = JSON.parse(read("packages/cli/package.json")) as { version: string };
    const listing = JSON.parse(read("server.json")) as { version: string; description: string; packages: { version: string }[] };
    assert.deepEqual([listing.version, ...listing.packages.map((p) => p.version)], [version, version]);
    assert.ok(listing.description.length <= 100, "the registry takes at most 100 characters");
    const next = JSON.parse(setVersion("server.json", read("server.json"), version, "99.0.0")) as typeof listing;
    assert.deepEqual([next.version, next.packages[0]?.version], ["99.0.0", "99.0.0"]);
  });

  it("releases nothing with an option that it doesn't know", () => {
    checkOptions(["minor", "--dry-run", "--no-checks", "--trailer=Co-Authored-By: Someone"]);
    for (const option of ["--help", "-h", "--dryrun", "--dry-run=true", "--trailer"]) assert.throws(() => checkOptions(["patch", option]), /there is no option/);
  });
});
