/** `traffic/unknown-names-alike`: operations of one API that treat names that the contract doesn't have differently. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryHost, TrafficCheck, type Exchange } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { trafficRulesFor } from "../src/gate.ts";

const operation = (more: object = {}) => ({ responses: { "200": { description: "OK" }, "4XX": { description: "Wrong" } }, ...more });
const limit = { name: "limit", in: "query", schema: { type: "integer" } };
const body = (more: object = {}) => ({ requestBody: { content: { "application/json": { schema: { type: "object", properties: { count: { type: "integer" }, id: { type: "integer", readOnly: true } }, ...more } } } } });
const API = {
  openapi: "3.1.0",
  info: { title: "A", version: "1" },
  paths: {
    "/a": { get: operation({ parameters: [limit] }), post: operation(body()) },
    "/b": { get: operation({ parameters: [limit] }), post: operation(body()) },
    "/c": { get: operation(), post: operation(body({ additionalProperties: false })) },
  },
};
type Sent = readonly [request: string, status: number, body?: unknown];
const found = async (...sent: Sent[]) => {
  const uri = "mem:///a.json";
  const graph = await openapiPack.assemble(uri, new MemoryHost({ [uri]: JSON.stringify(API) }));
  const traffic = openapiPack.traffic!(graph, "3.1.0");
  const check = new TrafficCheck(graph, traffic);
  for (const [i, [request, status, value]] of sent.entries()) {
    const [method = "", address = ""] = request.split(" ");
    const [path = "", query = ""] = address.split("?");
    const exchange: Exchange = { at: `line ${i + 1}`, method, path, query, headers: value === undefined ? {} : { "content-type": "application/json" }, body: value === undefined ? "" : JSON.stringify(value), status, answerHeaders: {}, answerBody: "" };
    const result = traffic.sites[0]!.compare(exchange, path);
    assert.ok("operations" in result, request);
    check.add(result, exchange);
  }
  return check.issues({ api: "a", format: "openapi", context: "ci" }).filter((i) => i.ruleId === "traffic/unknown-names-alike");
};
const messages = async (...sent: Sent[]) => (await found(...sent)).map((i) => i.message);

it("says which operations take unknown query parameters, and which refuse them", async () => {
  const [issue, ...more] = await found(["GET /a?limt=secret", 200], ["GET /b?limit=1", 200], ["GET /b?limt=secret", 400]);
  assert.deepEqual([issue?.severity, issue?.location.pointer, more.length], ["warn", "/paths", 0]);
  assert.equal(issue?.message, "Some operations accept query parameters that the contract doesn't have, and others refuse them: accepted by 1 (GET /a), refused by 1 (GET /b), of 6 operations");
  assert.doesNotMatch(JSON.stringify(issue), /secret|limt/);
});

it("says nothing if all do the same", async () => {
  assert.deepEqual(await messages(["GET /a?x=1", 200], ["GET /b?x=1", 200]), []);
  assert.deepEqual(await messages(["GET /a", 200], ["GET /a?x=1", 400], ["GET /b", 200], ["GET /b?x=1", 422]), []);
});

it("keeps the body apart, and leaves out what the contract decides", async () => {
  const all: Sent[] = [["POST /a", 200, { cuont: 1 }], ["POST /b", 200, { count: 1 }], ["POST /b", 400, { cuont: 1 }], ["POST /c", 200, { count: 1 }], ["POST /c", 400, { cuont: 1 }]];
  assert.deepEqual(await messages(...all, ["GET /a?x=1", 200]), ["Some operations accept body fields that the contract doesn't have, and others refuse them: accepted by 1 (POST /a), refused by 1 (POST /b), of 6 operations"]);
});

it("doesn't take another error for a refusal", async () => {
  const took: Sent = ["GET /a?x=1", 200];
  for (const [why, ...sent] of [
    ["it has no names to misspell", ["GET /c?x=1", 200]],
    ["it never worked", ["GET /b?x=1", 400]],
    ["nobody was there", ["GET /b", 200], ["GET /b?x=1", 404]],
    ["no access", ["GET /b", 200], ["GET /b?x=1", 401]],
    ["the server failed", ["GET /b", 200], ["GET /b?x=1", 500]],
    ["something else was wrong too", ["GET /b", 200], ["GET /b?x=1&limit=many", 400]],
    ["it took another one", ["GET /b?y=1", 200], ["GET /b?x=1", 400]],
    ["it refuses right ones too", ["GET /b", 200], ["GET /b?limit=3", 422], ["GET /b?limit=3&x=1", 422]],
    ["both have one", ["POST /b", 200, { count: 1 }], ["POST /b?x=1", 400, { cuont: 1 }]],
  ] as [string, ...Sent[]][]) assert.deepEqual(await messages(took, ...sent), [], why);
  // What is read-only isn't reported, and can be why
  assert.deepEqual(await messages(["POST /a", 200, { cuont: 1 }], ["POST /b", 200, { count: 1 }], ["POST /b", 400, { id: 1, cuont: 1 }]), []);
  assert.deepEqual(await messages(["GET /c?x=1", 200], ["GET /b", 200], ["GET /b?x=1", 400]), [], "only one without names took it");
});

it("a gate asks for it only by its name, as it doesn't break the contract", () => {
  const rule = "traffic/unknown-names-alike";
  assert.equal(trafficRulesFor("traffic/*", openapiPack).includes(rule), false);
  assert.deepEqual(trafficRulesFor(rule, openapiPack), [rule]);
});
