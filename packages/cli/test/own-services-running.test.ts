/** Our own services do what their contracts say: `apiward cases` makes the requests, and `apiward verify` judges the answers. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { folder, launch, MAIN } from "./folder.ts";

const CONTRACTS = fileURLToPath(new URL("../../../contracts/", import.meta.url));
const temp = folder().dir;

/** The credentials that `apiward cases` makes up. */
const env = { ...process.env, NO_COLOR: "1", APIWARD_TOKEN: "mock-token" };
writeFileSync(join(temp, "api.yaml"), 'openapi: 3.1.0\ninfo: { title: A, version: "1" }\npaths: { /a: { get: { responses: { "200": { description: OK } } } } }\n');

async function start(args: readonly string[]): Promise<string> {
  const { until } = launch(temp, [...args, "--port", "0"], { APIWARD_TOKEN: args.includes("--state") ? undefined : env.APIWARD_TOKEN });
  return (await until(/(?:listening|mocks) on (http:\S+)/))[1] as string;
}

const apiward = (...args: string[]) => {
  const { stdout, stderr, status } = spawnSync(process.execPath, [MAIN, ...args], { cwd: temp, env, encoding: "utf8", maxBuffer: 100_000_000 });
  assert.ok(status === 0 || status === 1, stderr);
  return stdout;
};

interface Line {
  readonly case: string;
  readonly expect: "accepted" | "refused" | "undefined";
  readonly request: { readonly method: string; readonly url: string; readonly headers: Record<string, string>; readonly body?: string };
  readonly response: { readonly status: number; readonly headers: Record<string, string>; readonly body: string };
}

async function answers(contract: string, args: readonly string[]) {
  const url = await start(args);
  const spec = join(CONTRACTS, contract);
  const lines: Line[] = [];
  const cases = apiward("cases", spec).trim().split("\n").map((text) => JSON.parse(text) as Omit<Line, "response">);
  // What must not be there is asked for before a PUT makes it
  const isEarly = (c: (typeof cases)[number]) => c.case.endsWith("/path/not-found") && c.request.method !== "PUT";
  for (const one of [...cases.filter(isEarly), ...cases.filter((c) => !isEarly(c))]) {
    const { method, url: path, headers, body } = one.request;
    const r = await fetch(url + path, { method, headers, ...(body !== undefined ? { body } : {}) });
    lines.push({ ...one, response: { status: r.status, headers: Object.fromEntries(r.headers), body: await r.text() } });
  }
  const recording = join(temp, `${contract}l`);
  writeFileSync(recording, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const { issues } = JSON.parse(apiward("verify", recording, "--spec", spec, "--server", url, "--format", "json")) as { issues: { severity: string; ruleId: string; message: string }[] };
  return { lines, problems: issues.filter((i) => i.severity !== "info").map((i) => `${i.ruleId} ${i.message}`) };
}

/** Wrong requests that were taken. */
const accepted = (lines: readonly Line[]) => lines.filter((l) => l.expect === "refused" && l.response.status < 400).map((l) => l.case);

describe("our own services do what their contracts say", () => {
  it("apiward serve", async () => {
    const { lines, problems } = await answers("checks.json", ["serve"]);
    assert.ok(lines.length > 200, String(lines.length));
    // A batch goes on after a wrong item, and says what is wrong with it
    const isItem = (l: Line) => l.case.startsWith("precheckBatch/body/items/0/");
    assert.deepEqual(accepted(lines.filter((l) => !isItem(l))), []);
    for (const l of lines.filter((l) => isItem(l) && l.expect === "refused")) {
      const [first] = (JSON.parse(l.response.body) as { results: { pass: boolean; problem: { status: number } | null }[] }).results;
      assert.ok(first !== undefined && !first.pass && first.problem !== null && [400, 422].includes(first.problem.status), `${l.case}: ${l.response.body}`);
    }
    assert.deepEqual(problems.filter((p) => !/^traffic\/wrong-request-refused POST \/v1\/precheck\/batch accepts a wrong request: The body at \/items\/\*/.test(p)), []);
  });

  it("apiward serve takes a field once, from the address or the body", async () => {
    const url = await start(["serve"]);
    const spec = readFileSync(join(temp, "api.yaml"), "utf8");
    const nameOf = async (query: string, body: object) => {
      const r = await fetch(`${url}/v1/check${query}`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer mock-token" }, body: JSON.stringify({ spec, ...body }) });
      const answer = (await r.json()) as { api?: { name: string }; code?: string };
      return answer.api?.name ?? answer.code;
    };
    assert.deepEqual([await nameOf("?api=a", {}), await nameOf("?api=a", { api: null }), await nameOf("?api=a", { api: "a" }), await nameOf("?api=a", { api: "b" })], ["a", "a", "a", "INVALID_FIELD"]);
  });

  for (const [contract, args] of [["mocks.json", ["mock", "--uploads", "mocks"]], ["sessions.json", ["mock", "api.yaml", "--state"]]] as const) {
    it(`apiward ${args.join(" ")}`, async () => {
      const { lines, problems } = await answers(contract, args);
      assert.ok(lines.length > 0);
      assert.deepEqual([accepted(lines), problems], [[], []]);
    });
  }

  it("apiward serve publishes the contract that we review", async () => {
    const url = await start(["serve"]);
    // contracts/ has no real version, or every release would change it
    const { same, ignored } = JSON.parse(apiward("drift", `${url}/openapi.json`, join(CONTRACTS, "checks.json"), "--ignore", "/info/version", "--format", "json")) as { same: boolean; ignored: unknown };
    assert.deepEqual([same, ignored], [true, [{ pointer: "/info/version", differs: true }]]);
  });

  it("for each contract that we have", () => {
    const config = readFileSync(join(CONTRACTS, ".apiward.yaml"), "utf8");
    assert.deepEqual([...config.matchAll(/entry: (\S+\.json)/g)].map((m) => m[1]).sort(), ["checks.json", "mocks.json", "sessions.json"]);
  });
});
