import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, globSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { npmCommand, program } from "../src/programs.ts";
import { folder } from "./folder.ts";

const isWindows = process.platform === "win32";

describe("the programs that we start", () => {
  it("are found by the system, except on Windows", () => {
    assert.equal(program("git", "linux", {}), "git");
    assert.equal(program("git", "darwin", {}), "git");
  });

  it("are never looked for in the folder that they run in", () => {
    const none = "C:\\Windows\\System32\\git.exe";
    for (const PATH of ["", ".", ";;", "bin;.\\bin", "\\bin", "C:bin", '"."']) assert.equal(program("git", "win32", { PATH, SystemRoot: "C:\\Windows" }), none, PATH);
  });

  it("on Windows, a git.exe in a repository isn't started", { skip: !isWindows && "only Windows looks there" }, () => {
    const { dir } = folder();
    // Any program that isn't git
    copyFileSync(process.execPath, join(dir, "git.exe"));
    const version = (file: string) => spawnSync(file, ["--version"], { cwd: dir, encoding: "utf8" }).stdout;
    assert.match(version(program("git")), /^git version /);
    assert.equal(version("git").trim(), process.version, "Windows doesn't look there any more: then programs.ts isn't needed");
  });

  it("on Windows, a folder in quotes can have a semicolon in its name", { skip: !isWindows && "only on Windows" }, () => {
    const { dir } = folder();
    mkdirSync(join(dir, "a;b"));
    copyFileSync(process.execPath, join(dir, "a;b", "tool.exe"));
    assert.equal(program("tool", "win32", { PATH: `C:\\none;"${join(dir, "a;b")}";C:\\other` }), join(dir, "a;b", "tool.exe"));
  });

  it("npm and npx start on each system", () => {
    for (const name of ["npm", "npx"] as const) {
      const [file, first] = npmCommand(name);
      assert.match(spawnSync(file, [...first, "--version"], { encoding: "utf8" }).stdout, /^\d+\.\d+\.\d+/, name);
    }
  });

  it("are never started by their name alone", () => {
    const root = fileURLToPath(new URL("../../..", import.meta.url));
    const files = globSync(["packages/*/src/**/*.ts", "action/src/**/*.ts", "scripts/*.ts", "bench/**/*.ts"], { cwd: root });
    assert.ok(files.length > 100);
    const wrong = files.flatMap((file) => [...readFileSync(join(root, file), "utf8").matchAll(/(\w+)\(\s*"(?:git|gh|npm|npx|node|docker|taskkill)", *(?:\[|args)/g)].map((m) => `${file}: ${m[0]}`));
    assert.deepEqual(wrong, [], 'write program("git"), or npmCommand() for npm');
  });

  it("on Windows, a program of the system is found", { skip: !isWindows && "only on Windows" }, () => {
    assert.match(program("taskkill"), /\\System32\\taskkill\.exe$/i);
  });
});
