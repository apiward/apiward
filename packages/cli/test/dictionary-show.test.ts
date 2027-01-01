/** `apiward dictionary show`: what names mean, and whether a new one can be used. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadDictionary, unusedExcepts, type Dictionary } from "@apiward/engine";
import { showTerms } from "../src/dictionary-show.ts";
import { quick } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-show-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const TEXT = `in: [property, parameter, header]
terms:
  customerID: { means: "Who buys.\\nNever changes", schema: { type: string, format: uuid }, insteadOf: [custId] }
  X-Tenant: { in: [header], means: Whose data it is }
  amount: { means: What the customer pays }
  limit: {}
allow:
  - { pattern: "^is[A-Z]" }
flag:
  - { pattern: "Str$", message: Leave the type out }
`;
const dictionary = loadDictionary(TEXT, "mem:///d.yaml").dictionary as Dictionary;
const run = (folder: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, "dictionary", "show", ...args], { cwd: join(dir, folder), encoding: "utf8" });
  return { status, stdout, stderr };
};
const project = (folder: string, config: string, text?: string) => {
  mkdirSync(join(dir, folder));
  writeFileSync(join(dir, folder, ".apiward.yaml"), config);
  if (text !== undefined) writeFileSync(join(dir, folder, "d.yaml"), text);
  return folder;
};

describe("apiward dictionary show", () => {
  it("finds words in names, in other names and in meanings, the best first", () => {
    const names = (...words: string[]) => showTerms(dictionary, words).terms.map((t) => t.name);
    assert.deepEqual(names(), ["X-Tenant", "amount", "customerID", "limit"]);
    assert.deepEqual(names("CUSTOMER"), ["customerID", "amount"]);
    assert.deepEqual(names("amount", "customer"), ["amount", "customerID"]);
    assert.deepEqual(names("custid"), ["customerID"]);
    assert.deepEqual(names("nothing"), []);
  });

  it("says what the check would say about a name, and where", () => {
    const problems = (...words: string[]) => showTerms(dictionary, words, { free: "differs" }).problems.map((p) => p.message);
    assert.deepEqual(problems("custId", "nameStr", "colour", "colour"), ["custId is called customerID in the data dictionary", "nameStr: Leave the type out", "colour isn't in the data dictionary"]);
    assert.deepEqual(problems("customerID", "isPaid", "X-Tenant", "limit"), []);
    const of = (text: string, name: string) => showTerms(loadDictionary(text, "mem:///d.yaml").dictionary as Dictionary, [name]).problems;
    assert.deepEqual(showTerms(dictionary, ["customerid"]).problems, [{ name: "customerid", message: "customerid isn't in the data dictionary, which has customerID", in: ["property", "query", "path", "form"] }], "only headers don't care about the case");
    assert.deepEqual(of("in: [property, header]\nunregistered: { header: off }\n", "colour"), [{ name: "colour", message: "colour isn't in the data dictionary", in: ["property"] }]);
  });

  it("says if a pattern takes too long, and is quick with many names in a large dictionary", () => {
    const slow = loadDictionary("flag:\n  - { pattern: '(.*)(.*)(.*)(.*)(.*)\\1x$', message: No }\n", "mem:///d.yaml").dictionary as Dictionary;
    assert.match(showTerms(slow, ["a".repeat(3000)]).problems[0]?.message ?? "", /takes too long/);
    // Nobody knows whether one that takes too long is of use
    const excepts = loadDictionary("flag:\n  - { pattern: ^b, except: [^c], message: No }\n  - { pattern: ^a, except: ['(.*)(.*)(.*)(.*)(.*)\\1x$'], message: No }\n", "mem:///d.yaml").dictionary as Dictionary;
    assert.deepEqual(quick("except", () => unusedExcepts(excepts, [{ name: "a".repeat(3000), in: "property" }])), ["flag.0.except.0 (^c)"]);
    const places = loadDictionary("in: [property, query]\nflag:\n  - { pattern: ^tmp, in: [parameter], except: [^tmpfs, ^tmpl], passes: [tmplName], message: No }\n", "mem:///d.yaml").dictionary as Dictionary;
    const unused = (place: "path" | "query") => unusedExcepts(places, [{ name: "tmpfsId", in: place }]);
    assert.deepEqual([unused("path"), unused("query")], [["flag.0.except.0 (^tmpfs)"], []], "places that the dictionary isn't for don't count, and examples do");
    const terms = Array.from({ length: 20_000 }, (_, i) => `  name${i}Of: { extended: error, insteadOf: [other${i}] }`).join("\n");
    const large = loadDictionary(`in: [property, parameter, header, cookie]\nterms:\n${terms}\n`, "mem:///d.yaml").dictionary as Dictionary;
    const words = Array.from({ length: 100 }, (_, i) => `other${i}`);
    assert.ok(quick("100 names in a dictionary of 20,000", () => showTerms(large, words), 5000).problems.length >= 100);
  });

  it("prints them, and ends with 3 if there is no dictionary that can be read", () => {
    const good = project("good", "apis: {}\ndictionary: { file: d.yaml }\n", TEXT);
    assert.deepEqual(run(good, "custId"), { status: 0, stderr: "", stdout: "customerID  string (uuid)\n    Who buys.\n    Never changes\n    instead of custId\n\n✖ custId is called customerID in the data dictionary\n\n1 name found in d.yaml\n" });
    assert.ok(!run(good, "a\u001b[2Jb").stdout.includes("\u001b"), "nothing that a terminal would do");
    assert.match(run(good).stdout, /^X-Tenant {2}\(header\)\n {4}Whose data it is\n/);
    assert.equal(JSON.parse(run(good, "limit", "--format", "json").stdout).terms[0].name, "limit");
    for (const [folder, error] of [
      [project("none", "apis: {}\n"), /has no dictionary\.file/],
      [project("gone", "apis: {}\ndictionary: { file: d.yaml }\n"), /there is no d\.yaml/],
      [project("wrong", "apis: {}\ndictionary: { file: d.yaml }\n", "terms: 1\n"), /d\.yaml/],
    ] as const) {
      const { status, stdout, stderr } = run(folder);
      assert.deepEqual([status, stdout], [3, ""], folder);
      assert.match(stderr, error);
    }
  });
});
