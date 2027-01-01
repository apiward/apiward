import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { folder, MAIN } from "./folder.ts";

const READ_ONLY = new URL("../src/mcp/read-only.ts", import.meta.url).href;
const SECRET = "the-secret-value";
const OUTSIDE = /outside the project's folder, so it isn't read/;

/** With a schema from another file. */
const api = (ref: string) => `openapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths:\n  /a:\n    get:\n      responses:\n        "200": { description: OK, content: { application/json: { schema: { $ref: "${ref}" } } } }\n`;

/** A command as the tools of `apiward mcp` start it. */
function asTool(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, ["--import", READ_ONLY, MAIN, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return `${r.stdout}${r.stderr}`;
}

describe("a description that an agent checks", () => {
  it("can't lead out of the project, and doesn't say whether there is such a file", () => {
    const { dir, write } = folder();
    mkdirSync(join(dir, "project"));
    write("secret.yaml", `a: ${SECRET}\n`);
    const said = ["../secret.yaml", "../nothing.yaml", pathToFileURL(join(dir, "secret.yaml")).href].map((file) => {
      write("project/a.yaml", api(`${file}#/a`));
      const all = asTool(join(dir, "project"), "check", "a.yaml");
      assert.match(all, OUTSIDE, file);
      assert.doesNotMatch(all, new RegExp(`${SECRET}|must be object`), file);
      return all.replaceAll(/\S*(?:secret|nothing)\.yaml/g, "FILE").split("\n").sort(); // files are in the order of their names
    });
    assert.deepEqual(said[0], said[1]);
  });

  it("can't do it through a link, a baseline or a dictionary", { skip: process.platform === "win32" && "links need a right there" }, () => {
    const { dir, write } = folder();
    mkdirSync(join(dir, "project"));
    write("secret.yaml", `a: ${SECRET}\n`);
    symlinkSync(join(dir, "secret.yaml"), join(dir, "project/link.yaml"));
    symlinkSync(dir, join(dir, "project/up"));
    for (const file of ["link.yaml", "up/secret.yaml"]) {
      write("project/a.yaml", api(`${file}#/a`));
      assert.match(asTool(join(dir, "project"), "check", "a.yaml"), OUTSIDE, file);
    }
    write("project/a.yaml", api("#/info"));
    for (const more of ["dictionary: { file: ../secret.yaml }", "waivers: ../secret.yaml"]) {
      write("project/.apiward.yaml", `${more}\napis:\n  a: { entry: a.yaml }\n`);
      const all = asTool(join(dir, "project"), "check");
      assert.match(all, OUTSIDE, more);
      assert.doesNotMatch(all, new RegExp(SECRET), more);
    }
  });

  it("can use what is next to a config above, and a person can use everything", () => {
    const { dir, write, run } = folder();
    for (const name of ["service", "shared"]) mkdirSync(join(dir, name));
    write("shared/a.yaml", "a: { type: string }\n");
    write("service/a.yaml", api("../shared/a.yaml#/a"));
    assert.match(asTool(join(dir, "service"), "check", "a.yaml"), OUTSIDE);
    assert.doesNotMatch(run("check", "service/a.yaml").all, OUTSIDE);
    write(".apiward.yaml", "apis:\n  a: { entry: service/a.yaml }\n");
    assert.doesNotMatch(asTool(join(dir, "service"), "check"), /outside|Cannot resolve/);
  });

  it("can't do it in an earlier version either, also through a link", () => {
    const { dir, write } = folder();
    mkdirSync(join(dir, "project"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim();
    git("init", "-q");
    write("secret.yaml", "a: { type: string, enum: [the-secret-value] }\n");
    write("project/.apiward.yaml", "apis:\n  a: { entry: a.yaml }\n");
    for (const file of ["../secret.yaml", "link.yaml"]) {
      write("project/a.yaml", api(`${file}#/a`));
      git("add", ".");
      if (file === "link.yaml") {
        write("target", "../secret.yaml");
        git("update-index", "--add", "--cacheinfo", `120000,${git("hash-object", "-w", "--no-filters", "target")},project/link.yaml`);
      }
      git("commit", "-q", "-m", file);
      write("project/a.yaml", api("#/info"));
      const all = asTool(join(dir, "project"), "diff", "--base", "HEAD", "--format", "json");
      assert.match(all, /is outside of the project/, file); // not "no changes"
      assert.doesNotMatch(all, new RegExp(SECRET), file);
    }
  });
});
