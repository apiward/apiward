import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryHost, type MockAnswer, type MockSession } from "@apiward/engine";
import { openapiPack } from "../src/index.ts";

type Json = any;
const json = (schema: object, more: object = {}) => ({ content: { "application/json": { schema, ...more } } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const ORDER = { type: "object", required: ["id", "product", "created"], properties: { id: { type: "string", format: "uuid", readOnly: true }, product: { type: "string" }, count: { type: "integer" }, note: { type: "string" }, address: { type: "object", properties: { city: { type: "string" }, zip: { type: "string" } } }, created: { type: "string", format: "date-time", readOnly: true }, password: { type: "string", writeOnly: true } } };
const PATHS = {
  "/orders": { get: { responses: { 200: { description: "OK", ...json({ type: "array", items: ref("Order") }) } } }, post: { operationId: "createOrder", requestBody: json(ref("Order")), responses: { 201: { description: "Made", ...json(ref("Order")) } } } },
  "/orders/{orderId}": {
    parameters: [{ name: "orderId", in: "path", required: true, schema: { type: "string" } }],
    get: { operationId: "getOrder", responses: { 200: { description: "OK", ...json(ref("Order")) }, 404: { description: "None", ...json({ type: "object", required: ["code"], properties: { code: { const: "NO_ORDER" } } }) } } },
    put: { requestBody: json(ref("Order")), responses: { 200: { description: "OK", ...json(ref("Order")) } } },
    patch: { requestBody: { content: { "application/merge-patch+json": { schema: { type: "object" } }, "application/json-patch+json": { schema: { type: "array" } } } }, responses: { 200: { description: "OK", ...json(ref("Order")) } } },
    delete: { responses: { 204: { description: "Gone" } } },
  },
};

async function mockOf(paths: object = PATHS, { schemas = { Order: ORDER }, ...options }: Json = {}) {
  const all = new Map<string, { kept: Map<string, string>; counts: Map<string, number> }>();
  const sessions = (name: string): MockSession => {
    const s = all.get(name) ?? { kept: new Map(), counts: new Map() };
    all.set(name, s);
    return { get: (k) => s.kept.get(k), set: (k, v) => options.full !== true && (s.kept.set(k, v), true), delete: (k) => void s.kept.delete(k), next: (k) => (s.counts.set(k, (s.counts.get(k) ?? 0) + 1), (s.counts.get(k) as number) - 1) };
  };
  const host = new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas } }) });
  const graph = await openapiPack.assemble("mem:///a.json", host);
  const mock = openapiPack.mock!(graph, "3.1.0", { seed: 1, invalidStatus: 422, ...(options.off === true ? {} : { sessions }) });
  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}): MockAnswer & { json: Json } => {
    const [path = "", query = ""] = url.split("?");
    const found = mock.find(method, path);
    assert.ok(found !== undefined && "answer" in found, `${method} ${url} isn't found`);
    const answer = found.answer({ path, query, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? "" : JSON.stringify(body) });
    return { ...answer, json: answer.body === "" ? undefined : JSON.parse(answer.body) };
  };
  return { mock, call, all };
}
const told = (a: MockAnswer) => (a.warnings ?? []).filter((w) => w.ruleId === "mock/state").map((w) => w.message);

describe("mock with state", () => {
  it("finds, changes and deletes what a POST made", async () => {
    const { mock, call } = await mockOf();
    assert.deepEqual(mock.remembers, [{ by: "POST /orders", at: "/orders/{orderId}" }]);
    const made = call("POST", "/orders", { product: "lamp", count: 7, note: "n", address: { city: "Bonn", zip: "1" }, password: "p" });
    const at = `/orders/${made.json.id}`;
    assert.deepEqual([made.status, made.json.product, made.json.count, "password" in made.json], [201, "lamp", 7, false]);
    assert.deepEqual(call("GET", at).json, made.json);
    assert.deepEqual(call("HEAD", at).json, made.json);

    const patched = call("PATCH", at, { count: 2, note: null, address: { zip: "2" }, typo: 1 }, { "content-type": "application/merge-patch+json" });
    const { note: _, ...rest } = made.json;
    assert.deepEqual(patched.json, { ...rest, count: 2, address: { city: "Bonn", zip: "2" } });
    assert.deepEqual(call("GET", at).json, patched.json);

    // What a PUT leaves out is gone, but the client can't send `id` and `created`
    call("PUT", at, { product: "desk", password: "p" });
    assert.deepEqual(call("GET", at).json, { id: made.json.id, product: "desk", created: made.json.created });

    assert.equal(call("DELETE", at).status, 204);
    for (const [method, body] of [["GET"], ["DELETE"], ["PUT", { product: "x" }], ["PATCH", {}]] as const) assert.equal(call(method, at, body, method === "PATCH" ? { "content-type": "application/merge-patch+json" } : {}).status, 404, method);
    assert.deepEqual(call("GET", at).json, { code: "NO_ORDER" });
  });

  it("keeps sessions apart, and gives each the same answers", async () => {
    const { call } = await mockOf();
    const post = (session: string) => call("POST", "/orders", { product: "lamp" }, { prefer: `session=${session}` }).json;
    const [a1, b1, a2, b2] = [post("a"), post("b"), post("a"), post("b")];
    assert.deepEqual([a1, a2], [b1, b2]);
    assert.notEqual(a1.id, a2.id);
    call("DELETE", `/orders/${a1.id}`, undefined, { prefer: "session=a" });
    assert.equal(call("GET", `/orders/${a1.id}?__session=a`).status, 404);
    assert.equal(call("GET", `/orders/${a1.id}?__session=b`).status, 200);
    assert.equal(call("GET", `/orders/${a1.id}`).status, 404);
    assert.equal(call("GET", "/orders/x?__session=a%20b").status, 400);
  });

  it("answers as always without the option, and to those who ask for a certain answer", async () => {
    const off = await mockOf(PATHS, { off: true });
    assert.equal(off.mock.remembers, undefined);
    assert.equal(off.call("GET", "/orders/x").status, 200);
    const { call, all } = await mockOf();
    assert.deepEqual(call("GET", "/orders").json, off.call("GET", "/orders").json);
    for (const prefer of ["code=200", "dynamic=true", "seed=2"]) assert.equal(call("GET", "/orders/x", undefined, { prefer }).status, 200, prefer);
    call("POST", "/orders", { product: "lamp" }, { prefer: "dynamic=true" });
    assert.equal(call("POST", "/orders", { product: 1 }).status, 422);
    assert.equal(all.get("default")?.kept.size ?? 0, 0);
  });

  it("makes another one of an example each time", async () => {
    const example = { id: "2669e7f1-f52d-428d-8c5a-b4535c67ee41", product: "cedar", created: "2026-01-01T00:00:00Z" };
    const { call } = await mockOf({ ...PATHS, "/orders": { post: { requestBody: json(ref("Order")), responses: { 201: { description: "Made", headers: { Location: { schema: { type: "string" } } }, ...json(ref("Order"), { example }) } } } } });
    const [one, two] = [call("POST", "/orders", { product: "lamp" }), call("POST", "/orders", { product: "lamp" })];
    assert.deepEqual(one.json, example);
    assert.deepEqual({ ...two.json, id: "" }, { ...example, id: "" });
    assert.notEqual(two.json.id, one.json.id);
    assert.deepEqual([one, two].map((a) => a.headers["location"]), [one, two].map((a) => `/orders/${a.json.id}`));
    assert.deepEqual(call("GET", two.headers["location"] as string).json, two.json);
  });

  it("says so if the client chose the name of one that is there", async () => {
    const Tag = { type: "object", required: ["id"], properties: { id: { type: "string" }, color: { type: "string" } } };
    const paths = (more: object) => ({ "/tags": { post: { requestBody: json(ref("Tag")), responses: { 201: { description: "Made", ...json(ref("Tag")) }, ...more } } }, "/tags/{id}": { get: { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "OK", ...json(ref("Tag")) } } } } });
    const without = await mockOf(paths({}), { schemas: { Tag } });
    without.call("POST", "/tags", { id: "a", color: "red" });
    assert.deepEqual(told(without.call("POST", "/tags", { id: "a", color: "blue" })), ["The session had this resource already, and now has the new one"]);
    assert.deepEqual(without.call("GET", "/tags/a").json, { id: "a", color: "blue" });
    const conflict = await mockOf(paths({ 409: { description: "There is one" } }), { schemas: { Tag } });
    conflict.call("POST", "/tags", { id: "a", color: "red" });
    assert.equal(conflict.call("POST", "/tags", { id: "a", color: "blue" }).status, 409);
    assert.equal(conflict.call("GET", "/tags/a").json.color, "red");
  });
});

describe("mock with state: links", () => {
  const Order = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, customer: { type: "string" } } };
  const path = (...names: string[]) => names.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } }));
  const post = (links: object, answer: object = json({ type: "object", required: ["key"], properties: { key: { type: "string" } } }, { example: { key: "k1" } })) => ({ operationId: "make", requestBody: json(ref("Order")), responses: { 201: { description: "Made", headers: { "X-Id": { schema: { type: "string" }, example: "h1" } }, ...answer, links } } });
  const get = (id: string) => ({ operationId: id, responses: { 200: { description: "OK", ...json(ref("Order")) } } });
  const paths = (links: object) => ({ "/shops/{shop}/orders": { parameters: path("shop"), post: post(links) }, "/shops/{shop}/orders/{order}": { parameters: path("shop", "order"), get: get("getOrder"), delete: { operationId: "deleteOrder", responses: { 204: { description: "Gone" } } } }, "/customers/{customer}": { parameters: path("customer"), get: { operationId: "getCustomer", responses: { 200: { description: "OK", ...json({ type: "object" }) } } } } });

  it("say where a resource is, whatever its id is called", async () => {
    for (const [link, at] of [
      [{ operationId: "getOrder", parameters: { shop: "$request.path.shop", order: "$response.body#/key" } }, "/shops/s%201/orders/k1"],
      [{ operationId: "deleteOrder", parameters: { "path.order": "$response.body#/key" } }, "/shops/s%201/orders/k1"],
      [{ operationRef: "#/paths/~1shops~1{shop}~1orders~1{order}/get", parameters: { order: "$response.header.X-Id" } }, "/shops/s%201/orders/h1"],
      [{ operationId: "getOrder", parameters: { order: "o-{$request.body#/name}-{$statusCode}-{$request.query.q}" } }, "/shops/s%201/orders/o-lamp-201-z"],
      [{ operationId: "getOrder", parameters: { order: 7 } }, "/shops/s%201/orders/7"],
    ] as const) {
      const { mock, call } = await mockOf(paths({ it: link }), { schemas: { Order } });
      assert.deepEqual(mock.remembers, [{ by: "POST /shops/{shop}/orders", at: "/shops/{shop}/orders/{order}", link: "it" }]);
      const made = call("POST", "/shops/s%201/orders?q=z", { id: "x", name: "lamp", typo: 1 });
      assert.deepEqual(told(made), [], JSON.stringify(link));
      // The answer has only the key, so the rest is from the request
      assert.deepEqual(call("GET", at).json, { id: "x", name: "lamp" });
      assert.equal(call("GET", at.replace("s%201", "other")).status, 404);
    }
  });

  it("that can't be resolved are named, and nothing is remembered", async () => {
    for (const order of ["$response.body#/id", "$response.body#/key/deep", "$request.body", "$url", "$response.header.None", "$request.query.none", "$nonsense", "a{$response.body#/none}", null, {}]) {
      const { call, all } = await mockOf(paths({ it: { operationId: "getOrder", parameters: { order } } }), { schemas: { Order } });
      const made = call("POST", "/shops/s/orders", { id: "x" });
      assert.equal(made.status, 201);
      assert.deepEqual(told(made), ['Link "it" has no value for "order", so the mock doesn\'t remember what POST /shops/{shop}/orders made'], JSON.stringify(order));
      assert.equal(all.get("default")?.kept.size, 0);
    }
  });

  it("to something else aren't taken for what was made", async () => {
    const { mock, call } = await mockOf(paths({ customer: { operationId: "getCustomer", parameters: { customer: "$request.body#/customer" } }, lost: { operationId: "none" } }), { schemas: { Order } });
    assert.deepEqual(mock.remembers, [{ by: "POST /shops/{shop}/orders", at: "/shops/{shop}/orders/{order}" }]);
    assert.equal(call("GET", "/customers/c").status, 200);
    assert.deepEqual(told(call("POST", "/shops/s/orders", { id: "x" })), ['The answer has no property for "order", so the mock doesn\'t remember what POST /shops/{shop}/orders made. A link in the contract can say where it is']);
  });
});

describe("mock with state: other requests", () => {
  it("a PUT makes what no POST does, or what has a 201", async () => {
    const item = { parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }], get: { responses: { 200: { description: "OK", ...json(ref("M")) } } } };
    const M = { type: "object", required: ["name"], properties: { name: { type: "string" }, size: { type: "integer" } } };
    const { mock, call } = await mockOf({ "/m/{name}": { ...item, put: { requestBody: json(ref("M")), responses: { 200: { description: "Replaced", ...json(ref("M")) }, 201: { description: "Made", ...json(ref("M")) } } } }, "/settings": { get: item.get, put: { responses: { 204: { description: "OK" } } } } }, { schemas: { M } });
    assert.deepEqual(mock.remembers, [{ by: "PUT /m/{name}", at: "/m/{name}" }]);
    assert.equal(call("GET", "/m/a").status, 404);
    assert.deepEqual([1, 2].map((size) => call("PUT", "/m/a", { name: "a", size }).status), [201, 200]);
    assert.deepEqual(call("GET", "/m/a").json, { name: "a", size: 2 });
    assert.equal(call("GET", "/settings").status, 200);
  });

  it("a PUT keeps what the resource needs", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const properties = Object.fromEntries(["id", ...names].map((n) => [n, { type: "string" }]));
    const { call } = await mockOf({ "/t": { post: { requestBody: json(ref("In")), responses: { 201: { description: "Made", ...json(ref("T")) } } } }, "/t/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], get: { responses: { 200: { description: "OK", ...json(ref("T")) } } }, put: { requestBody: json(ref("In")), responses: { 204: { description: "OK" } } } } }, { schemas: { In: { type: "object", properties }, T: { type: "object", required: ["id", "p3", "p10"], properties } } });
    const made = call("POST", "/t", Object.fromEntries(["id", ...names].map((n) => [n, n]))).json;
    assert.equal(call("PUT", `/t/${made.id}`, { p1: "new" }).status, 204);
    assert.deepEqual(call("GET", `/t/${made.id}`).json, { id: "id", p1: "new", p3: "p3", p10: "p10" });
  });

  it("leaves a resource as it was if it can't use the change, and says when there is no room", async () => {
    const { call } = await mockOf();
    const { json: made } = call("POST", "/orders", { product: "lamp" });
    const patched = call("PATCH", `/orders/${made.id}`, [{ op: "remove", path: "/note" }], { "content-type": "application/json-patch+json" });
    assert.deepEqual(told(patched), ["The mock can't use this body to change the resource, so it stays as it was"]);
    assert.deepEqual(patched.json, made);
    assert.equal((await mockOf(PATHS, { full: true })).call("POST", "/orders", { product: "lamp" }).status, 507);
  });
});
