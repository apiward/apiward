import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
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
    symlinkSync(join(dir, "nothing.yaml"), join(dir, "project/dangling.yaml"));
    for (const file of ["link.yaml", "up/secret.yaml", "up/nothing.yaml", "dangling.yaml"]) {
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

  it("can't do it with its rules, its config or its entry", { skip: process.platform === "win32" && "links need a right there" }, () => {
    const { dir, write } = folder();
    for (const name of ["project/rules", "node_modules/pack"]) mkdirSync(join(dir, name), { recursive: true });
    mkdirSync(join(dir, "other/node_modules/x"), { recursive: true });
    const pack = (name: string) => `name: ${name}\nversion: 1.0.0\n`;
    write("secret.yaml", `a: ${SECRET}\n`);
    write("secret.js", `${SECRET} is not code`);
    write("project/a.yaml", api("#/info"));
    write("project/rules/apiward-pack.yaml", `${pack("rules")}rules: "x.*"\n`);
    const check = (config: string) => {
      write("project/.apiward.yaml", `${config}\n`);
      const all = asTool(join(dir, "project"), "check");
      assert.doesNotMatch(all, new RegExp(SECRET), config);
      return all;
    };
    const apis = "apis:\n  a: { entry: a.yaml }";
    symlinkSync(join(dir, "secret.yaml"), join(dir, "project/rules/x.yaml"));
    assert.match(check(`extends: [./rules]\n${apis}`), /outside the project's folder/);
    assert.match(check(`extends: [../secret.yaml]\n${apis}`), /outside the project's folder/);
    assert.match(check(`extends: []\nrules:\n  acme/a: { module: ../secret.js }\n${apis}`), /outside the project's folder/);
    assert.match(check("apis:\n  a: { entry: ../secret.yaml }"), /a: outside the project's folder, so it isn't read/);
    write("other/node_modules/x/settings.yaml", `a: ${SECRET}\n`);
    write("other/node_modules/x/rule.js", `${SECRET} is not code`);
    assert.match(check(`extends: [../other/node_modules/x/settings.yaml]\n${apis}`), /outside the project's folder/);
    assert.match(check(`extends: []\nrules:\n  acme/a: { module: ../other/node_modules/x/rule.js }\n${apis}`), /outside the project's folder/);
    write("project/b.graphql", "type Query { a: Int }\n");
    for (const pattern of ["../*.yaml", `${dir}/*.yaml`, "../*.nothing", "up/*.yaml"]) {
      if (pattern === "up/*.yaml") symlinkSync(dir, join(dir, "project/up"));
      const all = check(`apis:\n  a: { files: [b.graphql, "${pattern}"] }`);
      assert.match(all, /outside the project's folder/, pattern);
      assert.doesNotMatch(all, /secret|internal error/, pattern);
    }
    write("project/rules/apiward-pack.yaml", `${pack("rules")}rules: "../../*.yaml"\n`);
    assert.doesNotMatch(check(`extends: [./rules]\n${apis}`), /secret|internal error/);
    // A pack that is installed above, as in a repository with several packages
    write("node_modules/pack/package.json", { name: "pack", version: "1.0.0" });
    write("node_modules/pack/apiward-pack.yaml", pack("pack"));
    assert.doesNotMatch(check(`extends: ["npm:pack@^1.0.0"]\n${apis}`), /outside/);

    rmSync(join(dir, "project/.apiward.yaml"));
    symlinkSync(join(dir, "secret.yaml"), join(dir, "project/.apiward.yaml"));
    const all = asTool(join(dir, "project"), "check");
    assert.match(all, /outside the project's folder/);
    assert.doesNotMatch(all, new RegExp(SECRET));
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

  describe("in an earlier version", () => {
    /** What an agent's `diff` says about a commit with these files, when the project is alone in the working copy. */
    const compared = (before: (made: { readonly write: (name: string, content: string) => void; readonly git: (...args: string[]) => string; readonly dir: string }) => void, root = "") => {
      const { dir, write } = folder();
      for (const name of ["project", "shared"]) mkdirSync(join(dir, name));
      const at = join(dir, root);
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd: at, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim();
      git("init", "-q");
      write("shared/secret.yaml", `a: { type: string, enum: [${SECRET}] }\n`);
      write("project/.apiward.yaml", "apis:\n  a: { entry: a.yaml }\n");
      write("project/a.yaml", api("#/info"));
      before({ write, git, dir });
      git("commit", "-q", "-m", "first");
      write("project/.apiward.yaml", "apis:\n  a: { entry: a.yaml }\n");
      write("project/a.yaml", api("#/info"));
      const all = asTool(join(dir, "project"), "diff", "--base", "HEAD");
      assert.doesNotMatch(all, new RegExp(SECRET));
      return all;
    };
    /** Adds a link without one on the disk, which Windows doesn't allow everybody. */
    const link = (git: (...args: string[]) => string, write: (name: string, content: string) => void, name: string, to: string) => {
      write("project/target", to);
      git("update-index", "--add", "--cacheinfo", `120000,${git("hash-object", "-w", "--no-filters", join("project", "target"))},${name}`);
    };

    it("a reference can't be followed, and there aren't \"no changes\"", () => {
      const all = compared(({ write, git }) => {
        write("project/a.yaml", api("../shared/secret.yaml#/a"));
        git("add", ".");
      });
      assert.match(all, /shared\/secret\.yaml is outside of the project/);
    });

    it("nor through a link", () => {
      const all = compared(({ write, git }) => {
        write("project/a.yaml", api("link.yaml#/a"));
        git("add", ".");
        link(git, write, "project/link.yaml", "../shared/secret.yaml");
      });
      assert.match(all, /link\.yaml is outside of the project/);
    });

    it("nor through a link into a submodule", () => {
      const all = compared(({ write, git, dir }) => {
        const inside = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: join(dir, "shared"), stdio: "ignore" });
        inside("init", "-q");
        inside("add", ".");
        inside("commit", "-q", "-m", "first");
        write("project/a.yaml", api("link.yaml#/a"));
        git("add", ".");
        link(git, write, "project/link.yaml", "../shared/secret.yaml");
      });
      assert.match(all, /link\.yaml is outside of the project/);
    });

    it("nor when the repository is the project", () => {
      const all = compared(({ write, git }) => {
        write("project/a.yaml", api("../shared/secret.yaml#/a"));
        git("add", ".");
      }, "project");
      assert.match(all, /shared\/secret\.yaml is outside of the project/);
    });

    it("another scheme isn't a file, and the APIs are compared", () => {
      const all = compared(({ write, git }) => {
        write("project/a.yaml", api("urn:example:pet"));
        git("add", ".");
      });
      assert.doesNotMatch(all, /internal error|outside/);
      assert.match(all, /No breaking changes/);
    });

    it("a config that was outside can't tell which APIs are gone", () => {
      const all = compared(({ write, git }) => {
        write("shared/apiward.yaml", "apis:\n  a: { entry: a.yaml }\n  b: { entry: b.yaml }\n");
        git("add", ".");
        link(git, write, "project/.apiward.yaml", "../shared/apiward.yaml");
      });
      assert.match(all, /the config at HEAD is outside the project's folder/);
    });

    it("an entry that was outside isn't a new API", () => {
      const all = compared(({ write, git }) => {
        write("shared/a.yaml", api("#/info"));
        write("project/.apiward.yaml", "apis:\n  a: { entry: ../shared/a.yaml }\n");
        git("add", ".");
      });
      assert.match(all, /shared\/a\.yaml is outside of the project/);
      assert.doesNotMatch(all, /new API/);
    });
  });
});
