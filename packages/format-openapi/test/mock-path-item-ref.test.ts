/** The mock, test cases, recorded traffic and the documentation: a path with a $ref and more next to it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryHost } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

const says = (description: string, status = 200) => ({ responses: { [status]: { description } } });
const inQuery = (name: string, more: object = {}) => ({ name, in: "query", required: true, schema: { type: "string" }, ...more });
const graphOf = (paths: object, files: Record<string, object> = {}, more: object = {}) =>
  openapiPack.assemble("mem:///a.json", new MemoryHost(Object.fromEntries(Object.entries({ "a.json": { openapi: "3.2.0", info: { title: "A", version: "1" }, ...more, paths }, ...files }).map(([k, v]) => [`mem:///${k}`, JSON.stringify(v)]))));
const mockOf = async (...api: Parameters<typeof graphOf>) => {
  const mock = openapiPack.mock!(await graphOf(...api), "3.2.0", { seed: 1, invalidStatus: 422 });
  return (method: string, path: string, query = "") => {
    const found = mock.find(method, path);
    return found === undefined ? 404 : "allow" in found ? found.allow.join() : found.answer({ path, query, headers: {}, body: "" }).status;
  };
};

describe("a path item with a $ref and more next to it", () => {
  const x = { description: "Behind", servers: [{ url: "https://x.example.com" }], parameters: [inQuery("both", { schema: { type: "integer" } }), inQuery("behind")], get: { operationId: "got", ...says("Got") }, put: { operationId: "hidden", ...says("Hidden") } };
  const paths = { "/p": { $ref: "x.json", parameters: [inQuery("both"), inQuery("beside")], put: { operationId: "put", ...says("Put", 202) }, post: { operationId: "made", ...says("Made", 201) } }, "/q": { $ref: "x.json" } };
  const all = "both=text&behind=1&beside=1";

  it("answers the operations of both, and what is next to the reference counts first", async () => {
    const ask = await mockOf(paths, { "x.json": x });
    assert.deepEqual([ask("GET", "/p", all), ask("POST", "/p", all), ask("PUT", "/p", all), ask("DELETE", "/p", all)], [200, 201, 202, "GET,HEAD,POST,PUT"]);
    assert.deepEqual([ask("GET", "/p", "both=text&behind=1"), ask("GET", "/p", "both=text&beside=1")], [422, 422], "the parameters of both");
    assert.deepEqual([ask("POST", "/q"), ask("PUT", "/q", "both=1&behind=1"), ask("GET", "/q", "both=text&behind=1")], ["GET,HEAD,PUT", 200, 422], "another path isn't changed");
  });

  it("goes on over several references, and stops in a circle", async () => {
    const ask = await mockOf({ "/p": { $ref: "x.json", get: says("1") }, "/c": { $ref: "c.json", get: says("c") } }, {
      "x.json": { $ref: "y.json", get: says("2", 201), post: says("2", 201) },
      "y.json": { post: says("3", 202), additionalOperations: { COPY: says("3", 202) } },
      "c.json": { $ref: "d.json", post: says("c", 201) },
      "d.json": { $ref: "c.json", put: says("d", 202) },
    });
    assert.deepEqual([ask("GET", "/p"), ask("POST", "/p"), ask("COPY", "/p")], [200, 201, 202]);
    assert.deepEqual([ask("GET", "/c"), ask("POST", "/c"), ask("PUT", "/c")], [200, 201, 202]);
  });

  it("keeps what is there if the reference leads nowhere, and an empty operation hides nothing", async () => {
    const ask = await mockOf({ "/p": { $ref: "no.json", get: says("1") }, "/n": { $ref: "no.json" }, "/e": { $ref: "x.json", get: null } }, { "x.json": { get: says("2", 201) } });
    assert.deepEqual([ask("GET", "/p"), ask("GET", "/n"), ask("GET", "/e")], [200, 404, 201]);
  });

  it("is the same in test cases, traffic and the documentation", async () => {
    const graph = await graphOf(paths, { "x.json": x }, { webhooks: { sent: { $ref: "x.json", post: says("Sent") } } });
    const cases = openapiPack.cases!(graph, "3.2.0", 1).operations;
    assert.deepEqual(cases.map((o) => `${o.id} ${o.method} ${o.path}`), ["got GET /p", "put PUT /p", "made POST /p", "got GET /q", "hidden PUT /q"]);
    const traffic = openapiPack.traffic!(graph, "3.2.0");
    assert.deepEqual(traffic.operations.map((o) => o.label), ["GET /p", "PUT /p", "POST /p", "GET /q", "PUT /q"]);
    const docs = openapiPack.docs!(graph, "3.2.0");
    assert.deepEqual(docs.overview().operations.map((o) => `${o.method} ${o.path}`), ["GET /p", "PUT /p", "POST /p", "GET /q", "PUT /q", "GET sent", "PUT sent", "POST sent"]);
  });
});
