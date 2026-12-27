import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryHost } from "@apiward/engine";
import { graphqlPack } from "@apiward/format-graphql";
import { openapiPack } from "@apiward/format-openapi";
import { compareWithPublished, differences, DriftProblem, driftText, fetchPublished } from "../src/drift.ts";
import { quick } from "./slow-input.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "apiward-drift-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const api = (schema: object = { type: "string" }, more: object = {}) => ({
  openapi: "3.1.0", info: { title: "A", version: "1" }, ...more,
  paths: { "/a": { get: { responses: { 200: { description: "OK", content: { "application/json": { schema } } } } } } },
});
const URL_ = "https://api.example.com/openapi";
const compare = (published: unknown, reviewed: Record<string, unknown> = { "a.json": api() }) =>
  compareWithPublished(
    { id: "a", entry: "mem:///a.json" },
    { url: URL_, text: typeof published === "string" ? published : JSON.stringify(published), digest: "sha256:0" },
    [openapiPack],
    new MemoryHost(Object.fromEntries(Object.entries(reviewed).map(([name, doc]) => [`mem:///${name}`, JSON.stringify(doc)]))),
    { today: "2026-01-01", root: "mem:///" },
  );
const problem = (about: RegExp) => (err: unknown) => err instanceof DriftProblem && about.test(err.message);

/** Not `spawnSync`: the server that it asks is in this process. */
const run = (args: readonly string[], env: Record<string, string> = {}) =>
  new Promise<{ status: number | null; out: string; err: string }>((done) => {
    const proc = spawn(process.execPath, [MAIN, "drift", ...args], { cwd: dir, env: { ...process.env, NO_COLOR: "1", ...env } });
    let [out, err] = ["", ""];
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err += d));
    proc.on("close", (status) => done({ status, out, err }));
  });

async function serving(answer: RequestListener, use: (url: string) => Promise<void>) {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

describe("what is published is what was reviewed", () => {
  it("however it is written", async () => {
    for (const text of [JSON.stringify(api(), null, 4), 'paths: { /a: { get: { responses: { "200": { content: { application/json: { schema: { type: string } } }, description: OK } } } } }\ninfo: { version: "1", title: A }\nopenapi: 3.1.0\n']) {
      const report = await compare(text);
      assert.deepEqual([report.same, report.places], [true, { count: 0, first: [] }]);
      assert.equal(driftText(report), `a and ${URL_}\n  sha256:0\n\n✔ What is published is what was reviewed\n`);
    }
  });

  it("or differs for clients", async () => {
    const report = await compare(api({ type: "integer" }));
    assert.equal(report.same, false);
    assert.ok(report.result.changes.some((c) => c.class === "breaking"));
    assert.deepEqual(report.places.first, ["/paths/~1a/get/responses/200/content/application~1json/schema/type"]);
    assert.match(driftText(report), /✖ breaking [^]*1 place with another value:[^]*✖ What is published isn't/);
  });

  it("or differs only where no client looks", async () => {
    const report = await compare(api(undefined, { "x-owner": "team" }));
    assert.deepEqual([report.same, report.result.changes, report.places], [false, [], { count: 1, first: ["/x-owner"] }]);
  });

  it("also if both refer to the same remote file, which isn't fetched", async () => {
    // Also on the computer that publishes it
    for (const $ref of ["https://other.example.com/x.json", "https://api.example.com/x.json"]) {
      const remote = api({ $ref });
      assert.equal((await compare(remote, { "a.json": remote })).same, true);
      assert.equal((await compare(remote)).same, false);
    }
  });

  it("compared by its meaning if the reviewed one has several files", async () => {
    const split = { "a.json": api({ $ref: "x.json" }), "x.json": { type: "string" } };
    const report = await compare(api(), split);
    assert.deepEqual([report.same, report.split, report.places], [true, true, { count: 0, first: [] }]);
    assert.match(driftText(report), /several files, so paths and components are only compared/);
    const differs = await compare(api({ type: "integer" }), split);
    assert.equal(differs.same, false);
    assert.match(driftText(differs), /^a and .*\n  sha256:0\n\n(?:  [✖⚠·] .*\n)+\n  The reviewed description has several files.*\n\n✖ .*\n$/);
  });

  it("also outside of the paths if the reviewed one has several files", async () => {
    const split = { "a.json": api({ $ref: "x.json" }, { servers: [{ url: "https://a.example.com" }] }), "x.json": { type: "string" } };
    const report = await compare(api(undefined, { servers: [{ url: "https://b.example.com" }], components: { schemas: {} } }), split);
    assert.deepEqual([report.same, report.places], [false, { count: 1, first: ["/servers/0/url"] }]);
  });

  it("with the same content, wherever its references lead", async () => {
    // Data that looks like a reference, a file that nobody has, and the file itself by its name
    for (const [i, doc] of [api({ type: "object", example: { $ref: "pet.json" } }), api({ $ref: "gone.json" }), { ...api({ $ref: "a.json#/components/schemas/X" }), components: { schemas: { X: { type: "string" } } } }].entries()) {
      for (const text of [JSON.stringify(doc), JSON.stringify(doc, null, 2), `# YAML\n${JSON.stringify(doc)}`]) assert.equal((await compare(text, { "a.json": doc })).same, true, `${i} ${text}`);
      const { info, ...rest } = doc;
      const other = await compare({ ...rest, info: { ...info, version: "2" } }, { "a.json": doc });
      assert.deepEqual([other.same, other.places.first, other.result.changes.map((c) => c.kind)], [false, ["/info/version"], i === 1 ? ["reference-unresolved"] : []], String(i));
    }
  });

  it("for GraphQL too", async () => {
    const graphql = (reviewed: string, text: string) => compareWithPublished({ id: "a", entry: "mem:///a.graphql" }, { url: "https://api.example.com/schema", text, digest: "" }, [graphqlPack], new MemoryHost({ "mem:///a.graphql": reviewed }), { today: "2026-01-01", root: "mem:///" });
    const query = "type Query { a: Int }";
    const long = `${"# made by a tool\n".repeat(400)}${query}`;
    assert.equal((await graphql(long, long)).same, true);
    assert.equal((await graphql(query, long)).same, true);
    for (const twice of [`${query} type Query { secret: String }`, "type Query { a: Int a: String }", `${query} extend type Query { b: Int } extend type Query { c: Int }`]) {
      assert.equal((await graphql(query, twice)).same, false, twice);
      assert.equal((await graphql(twice, twice)).same, true, twice);
    }
    for (const page of ["", " \n", "<html>Sign in</html>", '{"error":"no"}']) await assert.rejects(graphql(query, page), DriftProblem, page);
  });

  it("is never said of something that can't be read", async () => {
    for (const text of ["", "<html><body>Sign in</body></html>", "{}", "[]", '{"error":"no"}']) await assert.rejects(compare(text), problem(/has no openapi description/), text);
    await assert.rejects(compare(JSON.stringify(api()).slice(0, -9)), problem(/can't be compared/));
    const page = { url: "https://api.example.com/schema.graphql", text: "<html>Sign in</html>", digest: "" };
    await assert.rejects(compareWithPublished({ id: "a", entry: "mem:///a.graphql" }, page, [graphqlPack], new MemoryHost({ "mem:///a.graphql": "type Query { a: Int }" }), { today: "2026-01-01", root: "mem:///" }), problem(/schema\.graphql can't be read/));
    await assert.rejects(compare(api({ $ref: "x.json" }), { "a.json": api({ $ref: "x.json" }), "x.json": { type: "string" } }), problem(/refers to x\.json, which isn't fetched; publish it as one file/));
    await assert.rejects(compare(api(), {}), DriftProblem);
  });

  it("is never said if a file of the reviewed one is missing or broken", async () => {
    const reviewed = api({ type: "object", properties: { x: { $ref: "x.json" } } });
    const published = api({ type: "object", properties: { x: { type: "integer" } } });
    const two = { ...reviewed, components: { schemas: { Y: { $ref: "y.json" } } } };
    await assert.rejects(compare(published, { "a.json": two, "y.json": {} }), problem(/^a can't be read completely.* x\.json, which doesn't exist/));
    assert.equal((await compare(published, { "a.json": reviewed })).same, false);
    const host = new MemoryHost({ "mem:///a.json": JSON.stringify(reviewed), "mem:///x.json": '{"type"' });
    await assert.rejects(compareWithPublished({ id: "a", entry: "mem:///a.json" }, { url: URL_, text: JSON.stringify(published), digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///" }), problem(/^a can't be read completely/));
  });

  it("is never said of a repeated key, which tools read differently", async () => {
    const twice = JSON.stringify(api()).replace(/}$/, ',"paths":{}}');
    await assert.rejects(compare(twice), problem(/Duplicate key "paths"/));
    const host = new MemoryHost({ "mem:///a.json": twice });
    const published = (text: string) => compareWithPublished({ id: "a", entry: "mem:///a.json" }, { url: URL_, text, digest: "" }, [openapiPack], host, { today: "2026-01-01", root: "mem:///" });
    await assert.rejects(published(JSON.stringify(api())), problem(/^a can't be read completely/));
    assert.equal((await published(twice)).same, true);
  });

  it("says where in the published one a change is", async () => {
    const { result } = await compare(api({ type: "integer" }));
    assert.deepEqual(result.changes.map((c) => [c.before?.uri, c.after?.uri]), [["a.json", URL_]]);
  });

  it("without following what a published file refers to on this computer", async () => {
    for (const $ref of ["mem:///x.json", "file:///x.json"]) {
      const { same, result } = await compare(api({ $ref }), { "a.json": api({ type: "integer" }), "x.json": { type: "integer" } });
      assert.deepEqual([same, result.changes.map((c) => c.kind)], [false, ["reference-lost"]], $ref);
    }
  });
});

describe("places with another value", () => {
  it("are counted, and the first ones named", () => {
    assert.deepEqual(differences({ a: [1, 2], b: null, "c/d": 1 }, { a: [1, 3], b: {}, e: 1 }), { count: 4, first: ["/a/1", "/b", "/c~1d", "/e"] });
    assert.deepEqual(differences([1], [1, 2]), { count: 1, first: [""] });
    assert.deepEqual(differences({}, []), { count: 1, first: [""] });
    const many = differences({}, Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i])));
    assert.deepEqual([many.count, many.first.length, many.first[0]], [50, 20, "/k0"]);
  });

  it("aren't missed for names that every object has", () => {
    assert.deepEqual(differences({}, JSON.parse('{"__proto__":1,"toString":2}')).first, ["/__proto__", "/toString"]);
  });

  it("are found quickly in a hostile description", async () => {
    const nested = (end: number) => {
      let value: unknown = end;
      for (let i = 0; i < 100_000; i++) value = [value];
      return value;
    };
    await quick("deep", () => assert.equal(differences(nested(1), nested(2)).count, 1));
    const wide = (by: number) => Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, i + by]));
    await quick("wide", () => assert.equal(differences(wide(0), wide(1)).count, 100_000));
  });
});

describe("fetching what is published", () => {
  it("only takes addresses that are safe to ask", async () => {
    for (const [address, about] of [["openapi.yaml", /must start with/], ["file:///etc/hosts", /must start with/], ["http://api.example.com/a", /isn't encrypted/], ["http://localhost.example.com/a", /isn't encrypted/], ["http://127.0.0.1.example.com/a", /isn't encrypted/]] as const) await assert.rejects(fetchPublished(address), problem(about), address);
    await assert.rejects(fetchPublished("https://me:hidden@api.example.com/a"), (err: Error) => problem(/user name or password/)(err) && !err.message.includes("hidden"));
  });

  it("says what is wrong, without the query", async () => {
    let asked = 0;
    await serving((req, res) => {
      asked++;
      if (req.url!.startsWith("/moved")) res.writeHead(302, { location: "/ok" }).end();
      else if (req.url!.startsWith("/large")) res.end("x".repeat(3 * 1024 * 1024));
      else if (req.url!.startsWith("/latin")) res.end(Buffer.from([0x61, 0xe9, 0x61]));
      else if (req.url!.startsWith("/cut")) res.writeHead(200, { "content-length": "100" }).write("{", () => res.destroy());
      else if (req.url!.startsWith("/slow")) res.write("{");
      else res.writeHead(404).end();
    }, async (url) => {
      for (const [path, about] of [["moved", /answered 302, a redirect/], ["large", /larger than 1 MB/], ["latin", /isn't UTF-8/], ["cut", /can't be reached/], ["gone", /answered 404/]] as const)
        await assert.rejects(fetchPublished(`${url}/${path}?token=hidden`, { mostBytes: 1024 * 1024 }), (err: Error) => problem(about)(err) && !err.message.includes("hidden"), path);
      assert.equal(asked, 5);
      await assert.rejects(fetchPublished(`${url}/slow`, { timeoutMs: 200 }), problem(/within 0.2 seconds/));
    });
    await assert.rejects(fetchPublished("http://127.0.0.1:1/a"), problem(/can't be reached/));
  });

  it("sends the headers that it is given, instead of its own", async () => {
    let got: unknown;
    await serving((req, res) => ((got = [req.headers.accept, req.headers.authorization]), res.end("abc")), async (url) => {
      const { digest, text, url: shown } = await fetchPublished(`${url}/a?token=hidden#x`, { headers: { Accept: "text/plain", Authorization: "Bearer t" } });
      assert.deepEqual([got, text, shown, digest], [["text/plain", "Bearer t"], "abc", `${url}/a`, "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]);
    });
  });
});

describe("apiward drift", () => {
  writeFileSync(join(dir, "a.json"), JSON.stringify(api()));
  writeFileSync(join(dir, ".apiward.yaml"), "apis:\n  shop: { entry: a.json }\n");

  it("tells same, different and unknown apart", async () => {
    await serving((req, res) => {
      if (req.headers.authorization !== "Bearer t") res.writeHead(401).end();
      else res.end(JSON.stringify(req.url === "/new" ? api({ type: "integer" }) : api()));
    }, async (url) => {
      const auth = ["--header", "Authorization=PORTAL_AUTH"];
      const env = { PORTAL_AUTH: "Bearer t" };
      const [same, named, differs, refused] = await Promise.all([run([`${url}/a`, "a.json", ...auth], env), run([`${url}/a`, "--api", "shop", ...auth, "--output", "out.txt"], env), run([`${url}/new`, "a.json", "--format", "json", ...auth], env), run([`${url}/a`, "a.json"])]);
      assert.deepEqual([same.status, named.status, differs.status, refused.status], [0, 0, 1, 3], same.err + named.err + differs.err);
      assert.match(readFileSync(join(dir, "out.txt"), "utf8"), /^shop and [^]*✔/);
      const report = JSON.parse(differs.out) as Record<string, unknown>;
      assert.deepEqual([report["version"], report["same"], report["url"]], [1, false, `${url}/new`]);
      assert.deepEqual([refused.out, refused.err], ["", `apiward: ${url}/a answered 401\n`]);
    });
  });

  it("refuses wrong options, without repeating a secret", async () => {
    const url = "https://api.example.com/a";
    const wrong = await Promise.all([[], [url, "a.json", "b.json"], [url, "a.json", "--api", "shop"], [url, "a.json", "--header", "Authorization: hidden"], [url, "a.json", "--header", "X-Api-Key=hidden_abc123"], [url, "a.json", "--header", "Authorization=BROKEN"], [url, "a.json", "--format", "sarif"]].map((args) => run(args, { BROKEN: "hidden\nx" })));
    for (const { status, out, err } of wrong) assert.deepEqual([status, out, err.includes("hidden"), err.includes("internal")], [3, "", false, false], err);
  });
});
