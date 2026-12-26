import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { describeSessions } from "../src/mock/sessions.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), "apiward-mock-test-")));
const running: ChildProcess[] = [];
after(() => {
  for (const p of running) p.kill("SIGKILL");
  rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

let n = 0;
function project(files: Record<string, string>) {
  const dir = join(temp, String(n++));
  mkdirSync(dir);
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  for (const [name, text] of Object.entries(files)) write(name, text);
  return { dir, write };
}
async function start(files: Record<string, string>, args: string[] = []) {
  const { dir, write } = project(files);
  const proc = spawn(process.execPath, [MAIN, "mock", "--port", "0", ...args], { cwd: dir });
  running.push(proc);
  let out = "";
  for (const s of [proc.stdout, proc.stderr]) s.on("data", (d) => (out += d));
  const until = async (pattern: RegExp) => {
    for (let i = 0; i < 1000; i++) {
      const m = pattern.exec(out);
      if (m) return m;
      if (proc.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`${pattern} did not come (exit code ${proc.exitCode}): ${out}`);
  };
  const url = (await until(/mocks on (http:\S+)[^]*operation/))[1] as string;
  return { proc, write, until, get: async (path: string, init?: RequestInit) => fetch(url + path, init), output: () => out };
}
/** What it says when it can't start. */
const refused = (files: Record<string, string>, args: string[] = []) => {
  const r = spawnSync(process.execPath, [MAIN, "mock", "--port", "0", ...args], { cwd: project(files).dir, encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  return r.stderr;
};

const spec = (value: number, base = "/v1", version = "3.1.0") => `openapi: ${version}
info: { title: Orders, version: 1.0.0 }
servers: [{ url: "https://api.example.com${base}" }]
paths:
  /n:
    get:
      responses: { "200": { description: OK, content: { application/json: { example: ${value} } } } }
`;

describe("apiward mock", () => {
  it("serves a file, picks up changes, and keeps the last good one", async () => {
    const m = await start({ "api.yaml": spec(1) }, ["api.yaml"]);
    assert.equal(await (await m.get("/v1/n")).json(), 1);
    m.write("api.yaml", spec(2));
    await m.until(/Loaded again: api\.yaml changed/);
    assert.equal(await (await m.get("/v1/n")).json(), 2);
    m.write("api.yaml", "openapi: [");
    await m.until(/api\.yaml changed and has a mistake, so the mock stays as it was/);
    assert.equal(await (await m.get("/v1/n")).json(), 2);
    m.write("api.yaml", spec(3));
    await m.until(/Loaded again[^]*Loaded again/);
    assert.equal(await (await m.get("/v1/n")).json(), 3);
  });

  it("tells about names that aren't in the contract, and refuses them with --strict", async () => {
    const text = spec(1).replace("get:\n", 'get:\n      parameters: [{ name: status, in: query, schema: { type: string } }]\n');
    for (const args of [[], ["--strict"]]) {
      const m = await start({ "api.yaml": text }, ["api.yaml", ...args]);
      assert.equal((await m.get("/v1/n?stauts=geheim")).status, args.length === 0 ? 200 : 422);
      await m.until(args.length === 0 ? /⚠ Query parameter "stauts" isn't in the contract\. Did you mean "status"\?  mock\/parameter-unknown/ : /✖ Query parameter "stauts"/);
      assert.doesNotMatch(m.output(), /geheim/);
    }
  });

  it("stops when it is asked to", { skip: process.platform === "win32" }, async () => {
    const m = await start({ "api.yaml": spec(1) }, ["api.yaml"]);
    await (await m.get("/v1/n")).text();
    m.proc.kill("SIGTERM");
    assert.equal(await new Promise((done) => m.proc.on("exit", done)), 0);
  });

  it("serves the APIs of the project together", async () => {
    const config = `extends: []
apis:
  orders-v1: { entry: v1.yaml, status: deprecated, sunset: 2027-06-30 }
  orders-v2: { entry: v2.yaml }
  same: { entry: v2.yaml }
  gone: { entry: nowhere.yaml, status: retired }
  graph: { format: graphql, files: ["*.graphql"] }
`;
    const files = { ".apiward.yaml": config, "v1.yaml": spec(1), "v2.yaml": spec(2, "/v2"), "a.graphql": "type Query { a: Int }\n" };
    const m = await start(files);
    const old = await m.get("/v1/n");
    assert.deepEqual([await old.json(), old.headers.get("deprecation"), old.headers.get("sunset")], [1, "@0", "Wed, 30 Jun 2027 23:59:59 GMT"]);
    assert.equal(await (await m.get("/same/v2/n")).json(), 2);
    assert.match(m.output(), /graph is not an OpenAPI description, and only those can be mocked, so it is left out/);
    assert.match(m.output(), /orders-v1: http:\S+\/v1 \(1 operation, deprecated\)/);
    const one = await start(files, ["orders-v2"]);
    assert.equal(await (await one.get("/v2/n")).json(), 2);
    assert.equal((await one.get("/v1/n")).status, 404);
  });

  it("gives no answer to the first requests for an operation", async () => {
    const file = (more = "") => `openapi: 3.1.0
info: { title: A, version: "1" }
paths:
  /orders:
    post:
      operationId: create_order
      parameters: [{ name: Idempotency-Key, in: header, required: true, schema: { type: string } }]
      responses: { "201": { description: OK }, "503": { description: Busy } }
  /orders:pay:
    post: { responses: { "200": { description: OK } } }
${more}`;
    const m = await start({ "a.yaml": file() }, ["a.yaml", "--drop", "create_order", "--drop", "POST /orders:pay:2"]);
    const post = async (path: string, key?: string) => m.get(path, { method: "POST", ...(key !== undefined ? { headers: { "idempotency-key": key } } : {}) }).then((r) => r.status, () => "none");
    assert.equal(await post("/orders"), 422, "refused, so it doesn't count");
    assert.equal((await m.get("/orders?__code=503", { method: "POST" })).status, 503, "asked for, and not checked");
    assert.equal((await m.get("/orders?__code=204", { method: "POST", headers: { "idempotency-key": "k0" } })).status, 400, "the mock can't do that");
    assert.equal(await post("/orders", "k1"), "none");
    m.write("a.yaml", file("# changed\n"));
    await m.until(/Loaded again/);
    assert.equal(await post("/orders", "k1"), 201);
    assert.deepEqual([await post("/orders:pay"), await post("/orders:pay"), await post("/orders:pay")], ["none", "none", 200]);
    await m.until(/POST \/orders no answer \d+ ms, Idempotency-Key: k1\n[^]*POST \/orders 201 \d+ ms, Idempotency-Key: k1\n/);

    const files = { "a.yaml": file() };
    assert.match(refused(files, ["a.yaml", "--drop", "create_ordr:1"]), /there is no operation "create_ordr"; did you mean "create_order"\?/);
    for (const wrong of ["", ":1", "create_order:0"]) assert.match(refused(files, ["a.yaml", "--drop", wrong]), /--drop takes an operation/);
    assert.match(refused(files, ["--uploads", "x", "--drop", "create_order"]), /only without --uploads/);
  });

  it("uses --seed and --invalid-status", async () => {
    const api = `openapi: 3.1.0
info: { title: A, version: "1" }
paths:
  /n:
    get:
      parameters: [{ name: q, in: query, schema: { type: integer } }]
      responses: { "200": { description: OK, content: { application/json: { schema: { type: integer, maximum: 1000000, minimum: 0 } } } } }
`;
    const [a, b] = await Promise.all([start({ "a.yaml": api }, ["a.yaml"]), start({ "a.yaml": api }, ["a.yaml", "--seed", "2", "--invalid-status", "400"])]);
    assert.notEqual(await (await a.get("/n")).json(), await (await b.get("/n")).json());
    assert.deepEqual([(await a.get("/n?q=x")).status, (await b.get("/n?q=x")).status], [422, 400]);
  });

  it("says why it can't start", async () => {
    assert.match(refused({}), /no \.apiward\.yaml found; name a file/);
    assert.match(refused({}, ["nope.yaml"]), /there is no file nope\.yaml/);
    assert.match(refused({ ".apiward.yaml": "apis: { a: { entry: a.yaml } }\n" }, ["b"]), /no file b, and no API with that name in \.apiward\.yaml, which has a/);
    assert.match(refused({ "a.graphql": "type Query { a: Int }\n" }, ["a.graphql"]), /only those can be mocked/);
    assert.match(refused({ "a.yaml": spec(1, "", "3.0") }, ["a.yaml"]), /must have three numbers, such as 3\.0\.4/);
    assert.match(refused({ "a.yaml": spec(1) }, ["a.yaml", "--seed", "x"]), /--seed must be a whole number/);
    const busy = createServer();
    await new Promise<void>((done) => busy.listen(0, "127.0.0.1", done));
    const { port } = busy.address() as { port: number };
    const proc = spawn(process.execPath, [MAIN, "mock", "a.yaml", "--port", String(port)], { cwd: project({ "a.yaml": spec(1) }).dir });
    let err = "";
    proc.stderr.on("data", (d) => (err += d));
    assert.equal(await new Promise((done) => proc.on("close", done)), 3);
    busy.close();
    assert.match(err, /is in use; choose another one with --port/);
  });

  it("gives files with the same name different addresses, and says what leads nowhere", async () => {
    const lost = (n: number) => spec(n).replace("  /n:", "  /lost: { $ref: nope.yaml }\n  /n:");
    const m = await start({ "api.yaml": lost(1), "api.yml": spec(2) }, ["api.yaml", "api.yml"]);
    assert.deepEqual([await (await m.get("/api/v1/n")).json(), await (await m.get("/api-2/v1/n")).json()], [1, 2]);
    assert.match(m.output(), /api\.yaml: "\$ref": "nope\.yaml" leads nowhere/);
  });
});

describe("apiward mock --state", () => {
  const flow = (title = "Orders") => `openapi: 3.1.0
info: { title: ${title}, version: 1.0.0 }
servers: [{ url: "https://api.example.com/v1" }]
paths:
  /orders:
    post:
      requestBody: { content: { application/json: { schema: { type: object, properties: { product: { type: string } } } } } }
      responses: { "201": { description: Made, headers: { Location: { schema: { type: string, format: uri-reference } } }, content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } } }
  /orders/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
    get: { responses: { "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } } } }
    delete: { responses: { "204": { description: Gone } } }
components: { schemas: { Order: { type: object, required: [id, product], properties: { id: { type: string, format: uuid }, product: { type: string } } } } }
`;
  const post = (session: string, product = "lamp"): RequestInit => ({ method: "POST", body: JSON.stringify({ product }), headers: { "content-type": "application/json", prefer: `session=${session}` } });

  it("writes no control characters of a description to the terminal", async () => {
    const link = `        links: { "\\e[2J\\nfake": { operationId: getOrder, parameters: { id: "$response.body#/id" } } }`;
    const m = await start({ "api.yaml": flow().replace(/responses: \{ "201": \{ description: Made,/, (x) => `${x}${link.trim()},`).replace("get: { responses", "get: { operationId: getOrder, responses") }, ["api.yaml", "--state"]);
    await m.until(/makes \/orders\/\{id\} \(link "\\u001b\[2J\\u000afake"\)/);
  });

  it("remembers for each session, also with requests at the same time and when the file changes", async () => {
    const m = await start({ "api.yaml": flow() }, ["api.yaml", "--state"]);
    await m.until(/Remembers, for each session apart:\n    POST \/orders makes \/orders\/\{id\}/);
    const made = await Promise.all(Array.from({ length: 60 }, async (_, i) => {
      const r = await m.get("/v1/orders", post(`s${i % 2}`, `p${i}`));
      return { session: `s${i % 2}`, location: r.headers.get("location") as string, order: (await r.json()) as { id: string; product: string } };
    }));
    assert.equal(new Set(made.map((x) => `${x.session} ${x.order.id}`)).size, 60);
    m.write("api.yaml", flow("Other"));
    await m.until(/Loaded again: api\.yaml changed/);
    await Promise.all(made.map(async ({ session, location, order }, i) => {
      assert.equal(location, `/v1/orders/${order.id}`);
      assert.equal(order.product, `p${i}`);
      assert.deepEqual(await (await m.get(`${location}?__session=${session}`)).json(), order);
    }));

    const seen = async (method: string, path: string) => {
      const r = await m.get(path, { method });
      const text = await r.text();
      const at = path === "/__sessions" ? "/__sessions" : "/__sessions/{name}";
      const described = (describeSessions("x") as any).paths[at][method.toLowerCase()];
      if (described === undefined) assert.equal(r.status, 405);
      else assert.ok(described.responses[r.status], `${method} ${path} ${r.status}`);
      return text === "" ? r.status : (JSON.parse(text) as unknown);
    };
    const [s0, s1] = ["s0", "s1"].map((name) => ({ name, resources: 30 }));
    assert.deepEqual(await seen("GET", "/__sessions"), { sessions: [s0, s1] });
    assert.equal(await seen("DELETE", "/__sessions/s0"), 204);
    assert.deepEqual(await seen("GET", "/__sessions"), { sessions: [s1] });
    // It starts from the beginning
    assert.equal(((await (await m.get("/v1/orders", post("s0"))).json()) as { id: string }).id, ((await (await m.get("/v1/orders", post("new"))).json()) as { id: string }).id);
    await seen("GET", "/__sessions/s1");
    await seen("PUT", "/__sessions");
    assert.equal(await seen("DELETE", "/__sessions"), 204);
    assert.deepEqual(await seen("GET", "/__sessions"), { sessions: [] });
  });

  it("says when there is nothing to remember, and has no paths of its own without --state", async () => {
    const m = await start({ "api.yaml": spec(1) }, ["api.yaml", "--state"]);
    await m.until(/--state: nothing to remember/);
    const off = await start({ "api.yaml": flow() }, ["api.yaml"]);
    assert.equal((await off.get("/__sessions")).status, 404);
    assert.equal((await off.get("/v1/orders/x")).status, 200);
    assert.match(refused({}, ["--uploads", "x", "--state"]), /mock takes --state only without --uploads/);
  });
});
