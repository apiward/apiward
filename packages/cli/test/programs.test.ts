import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { program } from "../src/programs.ts";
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

  it("on Windows, a program of the system is found", { skip: !isWindows && "only on Windows" }, () => {
    assert.match(program("taskkill"), /\\System32\\taskkill\.exe$/i);
  });
});
