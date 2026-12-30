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
  const all = new Map<string, { kept: Map<string, string>; counts: Map<string, number>; answers: Map<string, string> }>();
  const sessions = (name: string): MockSession => {
    const s = all.get(name) ?? { kept: new Map(), counts: new Map(), answers: new Map() };
    all.set(name, s);
    return { get: (k) => s.kept.get(k), set: (k, v) => options.full !== true && (s.kept.set(k, v), true), delete: (k) => void s.kept.delete(k), list: (start) => [...s.kept].flatMap(([k, v]) => (k.startsWith(start) ? [v] : [])), answered: (k) => s.answers.get(k), remember: (k, v) => void s.answers.set(k, v), next: (k) => (s.counts.set(k, (s.counts.get(k) ?? 0) + 1), (s.counts.get(k) as number) - 1) };
  };
  const host = new MemoryHost({ "mem:///a.json": JSON.stringify(options.doc ?? { openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas } }) });
  const graph = await openapiPack.assemble("mem:///a.json", host);
  const mock = openapiPack.mock!(graph, options.version ?? "3.1.0", { seed: 1, invalidStatus: 422, ...(options.off === true ? {} : { sessions }) });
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
    assert.deepEqual(mock.remembers, [{ by: "POST /orders", at: "/orders/{orderId}", lists: "GET /orders" }]);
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
    assert.deepEqual([call("GET", "/orders").json, off.call("GET", "/orders").json.length > 0], [[], true]);
    for (const prefer of ["code=200", "code=200, dynamic=true"]) assert.equal(call("GET", "/orders/x", undefined, { prefer }).status, 200, prefer);
    call("POST", "/orders", { product: "lamp" }, { prefer: "code=201" });
    assert.equal(call("POST", "/orders", { product: 1 }).status, 422);
    assert.equal(all.get("default")?.kept.size ?? 0, 0);
    // These only say how new data is made, and the docs page sends them with each request
    const headers = (seed: number) => ({ prefer: `dynamic=true, seed=${seed}` });
    const made = call("POST", "/orders", { product: "lamp" }, headers(5)).json;
    assert.deepEqual(call("GET", `/orders/${made.id}`, undefined, headers(9)).json, made);
    assert.equal(call("GET", "/orders/x", undefined, headers(5)).status, 404);
  });

  it("makes another one of an example each time", async () => {
    const example = { id: "2669e7f1-f52d-428d-8c5a-b4535c67ee41", product: "cedar", created: "2026-01-01T00:00:00Z" };
    const { call } = await mockOf({ ...PATHS, "/orders": { post: { requestBody: json(ref("Order")), responses: { 201: { description: "Made", headers: { Location: { schema: { type: "string" } } }, ...json(ref("Order"), { example }) } } } } });
    const [one, two] = [call("POST", "/orders", { product: "lamp" }), call("POST", "/orders", { product: "lamp" })];
    assert.deepEqual(one.json, { ...example, product: "lamp" });
    assert.deepEqual({ ...two.json, id: "" }, { ...one.json, id: "" });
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
    assert.deepEqual(mock.remembers, []);
    assert.equal(call("GET", "/customers/c").status, 200);
    assert.deepEqual([told(call("POST", "/shops/s/orders", { id: "x" })), call("GET", "/shops/s/orders/x").status], [[], 200]);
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
    const patched = call("PATCH", `/orders/${made.id}`, JSON.parse(`${'{"address":'.repeat(50)}1${"}".repeat(50)}`), { "content-type": "application/merge-patch+json" });
    assert.deepEqual(told(patched), ["The mock can't use this body to change the resource, so it stays as it was"]);
    assert.deepEqual(patched.json, made);
    assert.equal((await mockOf(PATHS, { full: true })).call("POST", "/orders", { product: "lamp" }).status, 507);
  });
});

describe("mock with state: ids", () => {
  const path = (...names: string[]) => names.map((name) => ({ name, in: "path", required: true, schema: {} }));
  const post = (schema: object, more: object = {}, status = 201) => ({ requestBody: json({ type: "object" }), responses: { [status]: { description: "Made", ...json(schema), ...more } } });
  const get = (schema: object, more: object = {}) => ({ ...more, responses: { 200: { description: "OK", ...json(schema) } } });
  const T = (id: object, more: object = {}) => ({ type: "object", required: ["id"], properties: { id, name: { type: "string" }, ...more } });

  it("are never those of the parent", async () => {
    const Item = T({ type: "string" });
    const { call } = await mockOf({ "/orders/{id}/items": { parameters: path("id"), post: post(ref("Item")) }, "/orders/{id}/items/{itemId}": { parameters: path("id", "itemId"), get: get(ref("Item")) } }, { schemas: { Item } });
    const made = ["a", "b", "c"].map((name) => call("POST", "/orders/o1/items", { name }));
    assert.equal(new Set([...made.map((m) => m.json.id), "o1"]).size, 4);
    for (const m of made) {
      assert.deepEqual(told(m), []);
      assert.deepEqual(call("GET", `/orders/o1/items/${m.json.id}`).json, m.json);
    }
  });

  it("don't run out, whatever their type is", async () => {
    for (const id of [{ type: "integer" }, { type: "string" }, { type: "string", example: "t1" }]) {
      const { call } = await mockOf({ "/t": { post: post(ref("T"), { }) }, "/t/{id}": { parameters: path("id"), get: get(ref("T")) } }, { schemas: { T: T(id) } });
      const ids = Array.from({ length: 300 }, (_, i) => {
        const made = call("POST", "/t", { name: `n${i}` });
        assert.deepEqual([made.status, told(made)], [201, []]);
        return made.json.id as unknown;
      });
      assert.equal(new Set(ids).size, 300, JSON.stringify(id));
      assert.equal(call("GET", `/t/${String(ids[0])}`).json.name, "n0");
    }
  });

  it("can be in a header with an example, also without any body", async () => {
    const links = { get: { operationId: "getJob", parameters: { id: "$response.header.X-Id" } } };
    const { call } = await mockOf({ "/jobs": { post: { responses: { 202: { description: "Started", headers: { "X-Id": { schema: { type: "string" }, example: "j1" } }, links } } } }, "/jobs/{id}": { parameters: path("id"), get: get(ref("T"), { operationId: "getJob" }) } }, { schemas: { T: T({ type: "string" }) } });
    const ids = [1, 2, 3].map(() => call("POST", "/jobs").headers["x-id"] as string);
    assert.deepEqual([ids[0], new Set(ids).size], ["j1", 3]);
    // Nobody said more about it than where it is
    for (const id of ids) assert.deepEqual(call("GET", `/jobs/${id}`).json, { id });
  });

  it("come from the link to the resource itself, and not from that to its parent", async () => {
    const links = Object.fromEntries(["parentId", "id"].map((name) => [name, { operationId: "getT", parameters: { id: `$response.body#/${name}` } }]));
    const { mock, call } = await mockOf({ "/t": { post: post(ref("T"), { links }) }, "/t/{id}": { parameters: path("id"), get: get(ref("T"), { operationId: "getT" }) } }, { schemas: { T: T({ type: "string" }, { parentId: { type: "string" } }) } });
    assert.equal(mock.remembers?.[0]?.link, "id");
    call("POST", "/t", { id: "child", parentId: "root" });
    assert.deepEqual([call("GET", "/t/child").status, call("GET", "/t/root").status], [200, 404]);
  });

  it("are in the resource as in its address", async () => {
    const { call } = await mockOf({ "/t": { post: post({ type: "object", properties: { key: { type: "string" } } }, { links: { l: { operationId: "getT", parameters: { id: "$response.body#/key" } } } }) }, "/t/{id}": { parameters: path("id"), get: get(ref("T"), { operationId: "getT" }) } }, { schemas: { T: T({ type: "string" }) } });
    const { key } = call("POST", "/t", { name: "n" }).json;
    assert.deepEqual(call("GET", `/t/${key}`).json, { id: key, name: "n" });
  });

  it("count for HEAD too, if the contract has one", async () => {
    const { call } = await mockOf({ "/t": { post: post(ref("T")) }, "/t/{id}": { parameters: path("id"), get: get(ref("T")), head: { responses: { 200: { description: "OK" } } } } }, { schemas: { T: T({ type: "string" }) } });
    const { id } = call("POST", "/t", {}).json;
    assert.deepEqual([call("HEAD", `/t/${id}`).status, call("HEAD", "/t/none").status], [200, 404]);
  });
});

describe("mock with state: changes", () => {
  const parameters = [{ name: "id", in: "path", required: true, schema: {} }];
  const at = (schema: object, { put = { 200: { description: "OK", ...json(ref("T")) } }, body = ref("T"), type = "application/json" }: Json = {}) => {
    const T = { content: { [type]: { schema: ref("T") } } };
    return mockOf({ "/t/{id}": { parameters, get: { responses: { 200: { description: "OK", ...T } } }, put: { requestBody: json(body), responses: type === "application/json" ? put : { 200: { description: "OK", ...T } } }, patch: { requestBody: json({ type: "object" }), responses: { 200: { description: "OK", ...T } } } } }, { schemas: { T: schema } });
  };
  const thing = (properties: object, more: object = {}) => ({ type: "object", required: ["id"], properties: { id: { type: "string" }, ...properties }, ...more });

  it("reach what the contract wraps", async () => {
    const { call } = await at({ type: "object", required: ["data"], properties: { data: thing({ status: { type: "string" }, note: { type: "string" } }), meta: { type: "object", properties: { page: { type: "integer" } } } } }, { body: thing({ status: { type: "string" }, note: { type: "string" } }, { required: [] }) });
    assert.deepEqual(call("PUT", "/t/a", { id: "a", status: "OPEN", note: "n" }).json.data, { id: "a", status: "OPEN", note: "n" });
    assert.equal(call("PATCH", "/t/a", { status: "PAID" }).json.data.status, "PAID");
    assert.deepEqual(call("PUT", "/t/a", { status: "SENT" }).json.data, { id: "a", status: "SENT" });
    assert.deepEqual(call("GET", "/t/a").json.data, { id: "a", status: "SENT" });
    const lost = call("PATCH", "/t/a", { stauts: "x" });
    assert.deepEqual([told(lost).length, lost.json.data.status], [1, "SENT"]);
  });

  it("are shown for any media type that is JSON", async () => {
    const { call } = await at(thing({ status: { type: "string" } }), { type: "*/*" });
    call("PUT", "/t/a", { id: "a", status: "OPEN" });
    assert.deepEqual(call("PATCH", "/t/a", { status: "PAID" }).json, { id: "a", status: "PAID" });
    assert.deepEqual(call("PUT", "/t/a", { id: "a", status: "SENT" }).json, { id: "a", status: "SENT" });
  });

  it("by PUT leave out what isn't sent, also if something else is missing or has the value of the id", async () => {
    const line = { type: "object", required: ["id", "sku"], properties: { id: { type: "string", readOnly: true }, sku: { type: "string" } } };
    const { call } = await at(thing({ note: { type: "string" }, count: { type: "string" }, lines: { type: "array", items: line } }));
    call("PUT", "/t/1", { id: "1", note: "n", count: "1" });
    const { json: value } = call("PUT", "/t/1", { id: "1", lines: [{ sku: "a" }] });
    assert.deepEqual([Object.keys(value).sort(), value.lines.length, value.lines[0].sku, typeof value.lines[0].id], [["id", "lines"], 1, "a", "string"]);
    assert.deepEqual(call("GET", "/t/1").json, value);
  });

  it("by PUT are those of the client and not of an example, with 201 only for a new one", async () => {
    const { call } = await at(thing({ size: { type: "integer" } }), { put: { 201: { description: "Made", ...json(ref("T"), { example: { id: "x", size: 1 } }) }, 204: { description: "Replaced" } } });
    const made = call("PUT", "/t/b", { id: "b", size: 5 });
    assert.deepEqual([made.status, made.json], [201, { id: "b", size: 5 }]);
    assert.equal(call("PUT", "/t/b", { id: "b", size: 6 }).status, 204);
    assert.deepEqual(call("GET", "/t/b").json, { id: "b", size: 6 });
  });

  it("to null stay null where the property is needed, and don't invent anything", async () => {
    const { call } = await at(thing({ note: { type: ["string", "null"] }, name: { type: "string" }, free: { type: "string" }, address: { type: "object", required: ["zip"], properties: { zip: { type: ["string", "null"] } } } }, { required: ["id", "note", "name"] }));
    call("PUT", "/t/a", { id: "a", note: "n", name: "lamp", free: "f", address: { zip: "1" } });
    assert.deepEqual(call("PATCH", "/t/a", { note: null, name: null, free: null, address: { zip: null } }).json, { id: "a", note: null, name: "lamp", address: { zip: null } });
  });

  it("keep everything else when something is hidden", async () => {
    const { call } = await at(thing({ pw: { type: "string", writeOnly: true }, rows: { type: "array", items: { type: "object", properties: { n: { type: "integer" } } } } }, { additionalProperties: true }));
    const rows = Array.from({ length: 1500 }, (_, n) => ({ n }));
    for (let i = 0; i < 2; i++) assert.deepEqual(call("PUT", "/t/a", { id: "a", pw: "p", rows, extra: "e" }).json, { id: "a", rows, extra: "e" });
    assert.deepEqual(call("GET", "/t/a").json, { id: "a", rows, extra: "e" });
  });

  it("say what couldn't be checked", async () => {
    const { call } = await at(thing({ slow: { type: "string", pattern: "^(a+)+\\1$" } }));
    call("PUT", "/t/a", { id: "a", slow: "a".repeat(40) + "b" });
    assert.match(String(call("GET", "/t/a").unchecked), /^The answer: /);
  });
});

describe("mock with state: how contracts are written", () => {
  const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, shop: { type: "string" }, parentId: { type: "string" } } };
  const param = (name: string, more: object = {}) => ({ name, in: "path", required: true, schema: { type: "string" }, ...more });
  const post = (more: object = {}, schema: object = ref("T")) => ({ requestBody: json({ type: "object" }), responses: { 201: { description: "Made", ...json(schema), ...more } } });
  const get = (operationId = "getT", content: object = json(ref("T"))) => ({ operationId, responses: { 200: { description: "OK", ...content } } });
  const collection = (above: string, below: string, more: { post?: object; parameters?: object[]; get?: object } = {}) => ({ [above]: { post: post(more.post) }, [below]: { parameters: more.parameters ?? [param("id")], get: more.get ?? get(), delete: { responses: { 204: { description: "Gone" } } } } });
  const Location = (schema: object) => ({ headers: { Location: { schema, example: "https://example.com/else" } } });

  it("a link can take the parent's id from the answer", async () => {
    const links = { l: { operationId: "getT", parameters: { shop: "$response.body#/shop", order: "$response.body#/id" } } };
    const { call } = await mockOf({ "/shops/{shop}/orders": { parameters: [param("shop")], post: post({ links }) }, "/shops/{shop}/orders/{order}": { parameters: [param("shop"), param("order")], get: get() } }, { schemas: { T } });
    const made = [1, 2].map(() => call("POST", "/shops/s1/orders", {}).json);
    assert.deepEqual(made.map((m) => m.shop), ["s1", "s1"]);
    for (const m of made) assert.deepEqual(call("GET", `/shops/s1/orders/${m.id}`).json, m);
  });

  it("the only link can be that to the parent", async () => {
    const { mock, call } = await mockOf(collection("/t", "/t/{id}", { post: { links: { parent: { operationId: "getT", parameters: { id: "$response.body#/parentId" } } } } }), { schemas: { T } });
    assert.deepEqual(mock.remembers, [{ by: "POST /t", at: "/t/{id}" }]);
    const made = call("POST", "/t", { parentId: "root" }).json;
    assert.deepEqual([call("GET", `/t/${made.id}`).json, call("GET", "/t/root").status], [made, 404]);
  });

  it("paths can end with a slash, or be only one", async () => {
    for (const [above, below] of [["/t/", "/t/{id}/"], ["/", "/{id}"]] as const) {
      const { call } = await mockOf(collection(above, below, { post: Location({ type: "string" }) }), { schemas: { T } });
      const made = call("POST", above, { name: "n" });
      const at = below.replace("{id}", made.json.id);
      assert.equal(made.headers["location"], at);
      assert.deepEqual(call("GET", at).json, made.json);
      assert.deepEqual([call("DELETE", at).status, call("GET", at).status], [204, 404]);
    }
  });

  it("a Location can have to be a whole address, or one that isn't ours", async () => {
    const whole = await mockOf(collection("/t", "/t/{id}", { post: Location({ type: "string", format: "uri" }) }), { schemas: { T } });
    const made = whole.call("POST", "/t", {}, { host: "localhost:4010" });
    assert.equal(made.headers["location"], `http://localhost:4010/t/${made.json.id}`);
    const other = await mockOf(collection("/t", "/t/{id}", { post: Location({ type: "string", pattern: "^https:" }) }), { schemas: { T } });
    assert.match(told(other.call("POST", "/t", {}, { host: "localhost:4010" })).join(), /doesn't allow the address of the new resource as Location/);
    // Half of a character can't be in an address
    assert.equal(whole.call("POST", "/t", { id: "\ud800" }, { host: "localhost" }).status, 201);
  });

  it("values in the path can have a style", async () => {
    for (const [style, at] of [["matrix", (id: string) => `/t/;id=${id}`], ["label", (id: string) => `/t/.${id}`]] as const) {
      const { call } = await mockOf(collection("/t", "/t/{id}", { post: Location({ type: "string" }), parameters: [param("id", { style })] }), { schemas: { T } });
      const made = call("POST", "/t", { name: "n" });
      assert.equal(made.headers["location"], at(made.json.id));
      assert.deepEqual(call("GET", at(made.json.id)).json, made.json, style);
    }
  });

  it("the id can have another name in the path, and be of another type", async () => {
    const Order = { type: "object", required: ["id"], properties: { id: { type: "integer", readOnly: true }, name: { type: "string" }, customer: { type: "object", properties: { id: { type: "integer" } } } } };
    const at = (schema: object) => mockOf({ "/o/{orderId}": { parameters: [param("orderId")], get: get("g", json(schema)), put: { requestBody: json({ type: "object" }), responses: { 200: { description: "OK", ...json(schema) } } } } }, { schemas: { Order } });
    assert.deepEqual((await at(ref("Order"))).call("PUT", "/o/7", { name: "n" }).json, { id: 7, name: "n" });
    const wrapped = { type: "object", required: ["data"], properties: { data: ref("Order") } };
    assert.deepEqual((await at(wrapped)).call("PUT", "/o/7", { name: "n" }).json, { data: { id: 7, name: "n" } });
    const nameless = { type: "object", properties: { customer: { type: "object", properties: { id: { type: "integer" }, city: { type: "string" } } } } };
    assert.deepEqual((await at(nameless)).call("PUT", "/o/7", { customer: { city: "Bonn" } }).json, { customer: { city: "Bonn" } });
  });

  it("an answer can be YAML, or something that the mock can't write", async () => {
    const schema = ref("T");
    const { call } = await mockOf(collection("/t", "/t/{id}", { get: get("g", { content: { "application/json": { schema }, "application/yaml": { schema, example: { id: "other" } } } }) }), { schemas: { T } });
    const made = call("POST", "/t", { name: "n" }).json;
    assert.deepEqual(call("GET", `/t/${made.id}`, undefined, { accept: "application/yaml" }).json, made);
    const { mock } = await mockOf(collection("/t", "/t/{id}", { get: get("g", { content: { "text/plain": { schema: { type: "string" }, example: "hello" } } }) }), { schemas: { T } });
    const ask = (method: string, path: string, body = "") => {
      const found = mock.find(method, path);
      return found !== undefined && "answer" in found ? found.answer({ path, query: "", headers: { "content-type": "application/json" }, body }) : assert.fail();
    };
    const { id } = JSON.parse(ask("POST", "/t", "{}").body) as { id: string };
    const plain = ask("GET", `/t/${id}`);
    assert.deepEqual([plain.body, told(plain)], ["hello", ["The mock can't write what it remembers as text/plain, so this answer is about something else"]]);
  });

  it("a schema can have parts that can't be checked", async () => {
    const Slow = { type: "object", required: ["id"], properties: { id: { type: "string" }, slow: { type: "string", pattern: "^(a+)+\\1$" } } };
    const example = { id: "x", slow: `${"a".repeat(40)}b` };
    const { call } = await mockOf({ "/t": { post: { responses: { 201: { description: "Made", ...json(ref("T"), { example }) } } } }, "/t/{id}": { parameters: [param("id")], get: get() } }, { schemas: { T: Slow } });
    const ids = [1, 2].map(() => call("POST", "/t").json.id);
    assert.equal(new Set(ids).size, 2);
  });
});

describe("mock with state: what is kept", () => {
  const line = { type: "object", required: ["id", "n"], properties: { id: { type: "string", readOnly: true }, n: { type: "integer" } } };
  const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, rows: { type: "array", items: line }, text: { type: "string" } } };
  const paths = { "/t/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], get: { responses: { 200: { description: "OK", ...json(ref("T")) } } }, put: { requestBody: { content: { "application/json": { schema: ref("T") }, "text/csv": { schema: { type: "string" } } } }, responses: { 200: { description: "OK", ...json(ref("T"), { example: { id: "example" } }) } } } } };

  it("is complete, so each request shows the same, also for long lists", async () => {
    const { call } = await mockOf(paths, { schemas: { T } });
    call("PUT", "/t/a", { id: "a" });
    const put = call("PUT", "/t/a", { id: "a", rows: Array.from({ length: 1200 }, (_, n) => ({ n })) }, { prefer: "seed=5" });
    assert.deepEqual([told(put), put.json.rows.length, put.json.rows[1100].n, typeof put.json.rows[1100].id], [[], 1200, 1100, "string"]);
    assert.deepEqual(call("GET", "/t/a", undefined, { prefer: "dynamic=true, seed=9" }).json, put.json);
  });

  it("is never an example in place of a body that isn't read", async () => {
    const { call } = await mockOf(paths, { schemas: { T } });
    const large = call("PUT", "/t/a", { id: "a", text: "x".repeat(120_000) });
    assert.deepEqual([large.status, told(large).length], [200, 1]);
    assert.equal(call("GET", "/t/a").status, 404);
  });
});

describe("mock with state: wrapped resources", () => {
  const parameters = [{ name: "id", in: "path", required: true, schema: { type: "string" } }];
  const Order = { type: "object", required: ["id", "product", "created"], properties: { id: { type: "string", readOnly: true }, product: { type: "string" }, note: { type: "string" }, secret: { type: "string", readOnly: true }, created: { type: "string", format: "date-time", readOnly: true } } };
  const paths = (wrapper: string, made: object = ref("Order")) => {
    const wrap = (schema: object) => ({ type: "object", required: [wrapper], properties: { [wrapper]: schema } });
    const ok = { 200: { description: "OK", ...json(wrap(ref("Order"))) } };
    const links = { l: { operationId: "getOrder", parameters: { id: `$response.body#/${wrapper}/id` } } };
    return { "/orders": { post: { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", ...json(wrap(made)), links } } } }, "/orders/{id}": { parameters, get: { operationId: "getOrder", responses: ok }, put: { requestBody: json(wrap(ref("Order"))), responses: ok }, patch: { requestBody: json({ type: "object" }), responses: ok } } };
  };

  it("keep their id and what the client can't send, whatever the wrapper is called", async () => {
    for (const wrapper of ["data", "order", "thing"]) {
      const { call } = await mockOf(paths(wrapper), { schemas: { Order } });
      const made = call("POST", "/orders", { [wrapper]: { product: "lamp", note: "n" } }).json[wrapper];
      assert.deepEqual([made.product, made.note], ["lamp", "n"], wrapper);
      const put = call("PUT", `/orders/${made.id}`, { [wrapper]: { product: "desk" } });
      assert.deepEqual([told(put), put.json[wrapper]], [[], { id: made.id, product: "desk", created: made.created, ...(made.secret !== undefined ? { secret: made.secret } : {}) }], wrapper);
      assert.equal(call("PATCH", `/orders/${made.id}`, { [wrapper]: { note: "m" } }).json[wrapper].note, "m");
      assert.equal(call("PATCH", `/orders/${made.id}`, { note: "k" }).json[wrapper].note, "k");
      assert.deepEqual(call("GET", `/orders/${made.id}`).json[wrapper], { ...put.json[wrapper], note: "k" });
    }
  });

  it("have what was sent, also if the first answer only has the id", async () => {
    const { call } = await mockOf(paths("data", { type: "object", required: ["id"], properties: { id: { type: "string" } } }), { schemas: { Order } });
    for (const body of [{ product: "lamp" }, { data: { product: "lamp" } }]) {
      const { id } = call("POST", "/orders", body).json.data;
      const { data } = call("GET", `/orders/${id}`).json;
      assert.deepEqual([data.id, data.product], [id, "lamp"]);
    }
  });
});

describe("mock with state: addresses", () => {
  const param = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
  const T = { type: "object", required: ["id", "shop"], properties: { id: { type: "string" }, shop: { type: "string" }, color: { type: "string" } } };
  const ok = { 200: { description: "OK", ...json(ref("T")) } };
  const Location = { Location: { schema: { type: "string" }, example: "/else/example" } };

  it("don't change with the id in a body", async () => {
    const { call } = await mockOf({ "/t/{id}": { parameters: [param("id")], get: { responses: ok }, put: { requestBody: json({ type: "object" }), responses: ok }, patch: { requestBody: json({ type: "object" }), responses: ok } } }, { schemas: { T } });
    assert.equal(call("PUT", "/t/a", { id: "b", shop: "s" }).json.id, "a");
    for (const method of ["PUT", "PATCH"]) {
      const changed = call(method, "/t/a", { id: "b", shop: "s", color: "red" });
      assert.deepEqual([changed.json, told(changed).length], [{ id: "a", shop: "s", color: "red" }, 1], method);
      assert.deepEqual(told(call(method, "/t/a", { id: "a", shop: "s", color: "red" })), []);
    }
    assert.deepEqual([call("GET", "/t/a").json.id, call("GET", "/t/b").status], ["a", 404]);
  });

  it("say what a new resource belongs to, and are in its Location", async () => {
    const put = { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", headers: Location, ...json(ref("T")) } } };
    const { call } = await mockOf({ "/shops/{shop}/t/{id}": { parameters: [param("shop"), param("id")], get: { responses: ok }, put } }, { schemas: { T } });
    const made = call("PUT", "/shops/s1/t/o1", { color: "red" });
    assert.deepEqual([made.json, made.headers["location"]], [{ id: "o1", shop: "s1", color: "red" }, "/shops/s1/t/o1"]);
  });

  it("can be somewhere else than that of the POST", async () => {
    const links = { l: { operationId: "getT", parameters: { id: "$response.body#/id" } } };
    const { call } = await mockOf({ "/carts/{cart}/checkout": { parameters: [param("cart")], post: { responses: { 201: { description: "Made", headers: Location, links, ...json(ref("T")) } } } }, "/t/{id}": { parameters: [param("id")], get: { operationId: "getT", responses: ok } } }, { schemas: { T } });
    const made = call("POST", "/carts/c1/checkout");
    assert.equal(made.headers["location"], `/t/${made.json.id}`);
    assert.deepEqual(call("GET", made.headers["location"] as string).json, made.json);
  });

  it("are other ones each time, also with a limit, a pattern or a format", async () => {
    for (const id of [{ maxLength: 6 }, { maxLength: 3 }, { format: "email" }, { pattern: "^ORD-\\d{4}$" }, { pattern: "^[a-z]{4}$" }]) {
      const schema = { ...T, properties: { ...T.properties, id: { type: "string", ...id } } };
      const { call } = await mockOf({ "/t": { post: { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", ...json(ref("T")) } } } }, "/t/{id}": { parameters: [param("id")], get: { responses: ok } } }, { schemas: { T: schema } });
      const made = Array.from({ length: 150 }, () => call("POST", "/t", { shop: "s" }));
      assert.deepEqual([new Set(made.map((m) => m.json.id)).size, made.flatMap(told)], [150, []], JSON.stringify(id));
    }
  });
});

describe("mock with state: other contracts", () => {
  it("fields of a form in 2.0 that a PUT leaves out are gone", async () => {
    const Pet = { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, note: { type: "string" } } };
    const field = (name: string) => ({ name, in: "formData", type: "string" });
    const id = { name: "id", in: "path", required: true, type: "string" };
    const responses = { 200: { description: "OK", schema: { $ref: "#/definitions/Pet" } } };
    const { mock } = await mockOf({}, { version: "2.0", doc: { swagger: "2.0", info: { title: "A", version: "1" }, produces: ["application/json"], paths: { "/pets/{id}": { parameters: [id], get: { responses }, put: { consumes: ["application/x-www-form-urlencoded"], parameters: [field("name"), field("note")], responses } } }, definitions: { Pet } } });
    const ask = (method: string, body: string) => {
      const found = mock.find(method, "/pets/5");
      return found !== undefined && "answer" in found ? JSON.parse(found.answer({ path: "/pets/5", query: "", headers: { "content-type": "application/x-www-form-urlencoded" }, body }).body) : assert.fail();
    };
    assert.deepEqual(ask("PUT", "name=Rex&note=old"), { id: "5", name: "Rex", note: "old" });
    ask("PUT", "name=Max");
    assert.deepEqual(ask("GET", ""), { id: "5", name: "Max" });
  });

  it("a session means nothing without the option", async () => {
    const paths = { "/me": { get: { parameters: [{ name: "__session", in: "query", required: true, schema: { type: "string" } }], responses: { 200: { description: "OK" } } } } };
    const { mock } = await mockOf(paths, { off: true });
    const found = mock.find("GET", "/me");
    assert.ok(found !== undefined && "answer" in found);
    assert.equal(found.answer({ path: "/me", query: "__session=a%40b", headers: { prefer: "session=user@example.com" }, body: "" }).status, 200);
  });
});

describe("mock with state: what a contract can look like", () => {
  const param = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
  const one = (schema: object, { body = { type: "object" }, put = { 200: { description: "OK", ...json(ref("T")) } } }: Json = {}) => ({ schemas: { T: schema }, item: { parameters: [param("name")], get: { responses: { 200: { description: "OK", ...json(ref("T")) } } }, put: { requestBody: json(body), responses: put }, patch: { requestBody: json({ type: "object" }), responses: { 200: { description: "OK", ...json(ref("T")) } } } } });
  const at = (schema: object, more: object = {}) => {
    const { schemas, item } = one(schema, more);
    return mockOf({ "/secrets/{name}": item }, { schemas });
  };

  it("`data` isn't always a wrapper", async () => {
    for (const [type, value] of [[{ type: "string" }, "hunter2"], [{ type: "array", items: { type: "integer" } }, [1, 2, 3]]] as const) {
      const { call } = await at({ type: "object", required: ["data"], properties: { data: type, version: { type: "integer" } } });
      call("PUT", "/secrets/a", { data: value, version: 3 });
      assert.deepEqual(call("GET", "/secrets/a").json, { data: value, version: 3 });
      assert.deepEqual(call("PUT", "/secrets/a", { data: value }).json, { data: value });
    }
  });

  it("the parent can have the name of the id", async () => {
    const T = { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } };
    const { item } = one(T);
    const { call } = await mockOf({ "/orders/{id}/items/{itemId}": { ...item, parameters: [param("id"), param("itemId")] } }, { schemas: { T } });
    for (const body of [{ id: "i1", name: "n" }, { name: "n" }, { id: "i1", name: "n" }]) {
      const put = call("PUT", "/orders/o1/items/i1", body);
      assert.deepEqual([put.json, told(put)], [{ id: "i1", name: "n" }, []]);
    }
  });

  it("a PUT takes away what has no name in the contract, too", async () => {
    for (const schema of [{ type: "object", additionalProperties: { type: "string" } }, { type: "object", properties: { created: { type: "string", readOnly: true }, x: { type: "string" } } }]) {
      const { call } = await at(schema);
      call("PUT", "/secrets/a", { x: "1", y: "2" });
      call("PUT", "/secrets/a", { x: "3" });
      assert.deepEqual(call("GET", "/secrets/a").json, { x: "3" });
    }
  });

  it("a PUT takes away all that isn't needed of very many", async () => {
    const names = Array.from({ length: 60 }, (_, i) => `p${i}`);
    const properties = Object.fromEntries(names.map((n) => [n, { type: "integer" }]));
    const { call } = await at({ type: "object", required: names.filter((_, i) => i % 4 === 0), properties }, { body: { type: "object", properties } });
    call("PUT", "/secrets/a", Object.fromEntries(names.map((n, i) => [n, i])));
    call("PUT", "/secrets/a", {});
    assert.deepEqual(call("GET", "/secrets/a").json, Object.fromEntries(names.flatMap((n, i) => (i % 4 === 0 ? [[n, i]] : []))));
  });

  it("only the GET wraps it", async () => {
    const T = { type: "object", required: ["id", "name"], properties: { id: { type: "string" }, name: { type: "string" } } };
    const links = { l: { operationId: "getJob", parameters: { id: "$response.body#/id" } } };
    const { call } = await mockOf({ "/jobs": { post: { responses: { 202: { description: "Started", links, ...json(ref("T")) } } } }, "/jobs/{id}": { parameters: [param("id")], get: { operationId: "getJob", responses: { 200: { description: "OK", ...json({ type: "object", required: ["data"], properties: { data: ref("T") } }) } } } } }, { schemas: { T } });
    for (let i = 0; i < 3; i++) {
      const made = call("POST", "/jobs").json;
      assert.deepEqual(call("GET", `/jobs/${made.id}`).json, { data: made });
    }
  });

  it("null in a PATCH doesn't break one of several shapes, and works next to a wrapper", async () => {
    const pet = (kind: string, own: string, type: string) => ({ type: "object", required: ["kind", own], additionalProperties: false, properties: { kind: { const: kind }, [own]: { type }, note: { type: "string" } } });
    const { call } = await at({ oneOf: [pet("cat", "claws", "integer"), pet("dog", "bark", "string")] });
    call("PUT", "/secrets/a", { kind: "dog", bark: "woof", note: "n" });
    assert.deepEqual(call("PATCH", "/secrets/a", { bark: null, note: null }).json, { kind: "dog", bark: "woof" });
    assert.deepEqual(call("GET", "/secrets/a").json, { kind: "dog", bark: "woof" });

    const wrapped = await at({ type: "object", required: ["data"], properties: { data: { type: "object", properties: { title: { type: "string" } } }, meta: { type: "object", required: ["a"], properties: { a: { type: "integer" }, b: { type: "integer" } } } } });
    wrapped.call("PUT", "/secrets/a", { data: { title: "n" }, meta: { a: 1, b: 2 } });
    assert.deepEqual(wrapped.call("PATCH", "/secrets/a", { data: { title: "m" }, meta: { a: 5 } }).json, { data: { title: "m" }, meta: { a: 5, b: 2 } });
    assert.deepEqual(wrapped.call("PATCH", "/secrets/a", { data: { title: "k" }, meta: null }).json, { data: { title: "k" } });
  });

  it("a value that the resource can't have is said", async () => {
    const { call } = await at({ type: "object", properties: { n: { type: "integer", minimum: 1 }, lines: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } });
    assert.deepEqual(told(call("PUT", "/secrets/a", { n: 5, lines: [{}] })), []);
    const patched = call("PATCH", "/secrets/a", { n: 0 });
    assert.deepEqual([told(patched), patched.json.n >= 1], [['What was sent for "n" doesn\'t fit the schema of the resource, so the mock changed it'], true]);
  });

  it("201 is only for a new one, also next to 2XX", async () => {
    const ok = { description: "OK", ...json(ref("T")) };
    const { call } = await at({ type: "object", properties: { x: { type: "string" } } }, { put: { 201: ok, "2XX": ok } });
    assert.deepEqual([call("PUT", "/secrets/a", { x: "1" }).status, call("PUT", "/secrets/a", { x: "2" }).status], [201, 200]);
  });
});

describe("mock with state: what is made", () => {
  const param = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
  const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, product: { type: "string" } } };
  const ok = (schema: object = ref("T"), more: object = {}) => ({ description: "OK", ...json(schema, more) });
  const post = (made: object) => ({ requestBody: json({ type: "object" }), responses: { 201: made } });
  const item = (schema?: object) => ({ parameters: [param("id")], get: { operationId: "getT", responses: { 200: ok(schema) } }, put: { requestBody: json({ type: "object" }), responses: { 200: ok(schema) } } });

  it("is found in a wrapper without a link", async () => {
    const wrapped = { type: "object", required: ["data"], properties: { data: ref("T") } };
    const { call } = await mockOf({ "/t": { post: post(ok(wrapped)) }, "/t/{id}": item(wrapped) }, { schemas: { T } });
    const made = [1, 2].map(() => call("POST", "/t", { product: "lamp" }).json);
    assert.notEqual(made[0].data.id, made[1].data.id);
    for (const m of made) assert.deepEqual([m.data.product, call("GET", `/t/${m.data.id}`).json], ["lamp", m]);
  });

  it("isn't remembered if nothing says where it is, and the log says so", async () => {
    const paths = { "/t": { post: post({ description: "Made" }) }, "/t/{id}": item() };
    const { mock, call } = await mockOf(paths, { schemas: { T } });
    assert.deepEqual(mock.remembers, [{ by: "PUT /t/{id}", at: "/t/{id}" }]);
    assert.match(told(call("POST", "/t", {})).join(), /says where the new resource is/);
    const { put: _, ...rest } = item();
    const other = await mockOf({ ...paths, "/t/{id}": rest }, { schemas: { T } });
    assert.deepEqual([other.mock.remembers, told(other.call("POST", "/t", {})), other.call("GET", "/t/x").status], [[], [], 200]);
  });

  it("has what was sent if the answer is only the id", async () => {
    const links = { l: { operationId: "getT", parameters: { id: "$response.body" } } };
    const { call } = await mockOf({ "/t": { post: post({ ...ok({ type: "string" }), links }) }, "/t/{id}": item() }, { schemas: { T } });
    const id = call("POST", "/t", { product: "lamp" }).json;
    assert.deepEqual(call("GET", `/t/${id}`).json, { id, product: "lamp" });
  });

  it("has all that was sent, or the log says what it can't have", async () => {
    const Open = { ...T, additionalProperties: true, properties: { ...T.properties, n: { type: "integer", minimum: 1 }, lines: { type: "array", items: { type: "object", properties: { k: { type: "integer" } } } } } };
    const { call } = await mockOf({ "/t": { post: post(ok()) }, "/t/{id}": item() }, { schemas: { T: Open } });
    const sent = { product: "p", x: 1, y: { z: 2 }, lines: Array.from({ length: 1200 }, (_, k) => ({ k })) };
    const made = call("POST", "/t", sent);
    assert.deepEqual([made.json, told(made)], [{ ...made.json, ...sent }, []]);
    assert.deepEqual(call("GET", `/t/${made.json.id}`).json, made.json);
    assert.match(told(call("POST", "/t", { n: 0 })).join(), /sent for "n" doesn't fit/);
  });

  it("has the id that the client chose, also next to an example", async () => {
    const { call } = await mockOf({ "/t": { post: { ...post(ok(ref("T"), { example: { id: "ex", product: "cedar" } })), responses: { 201: ok(ref("T"), { example: { id: "ex", product: "cedar" } }), 409: { description: "There" } } } }, "/t/{id}": item() }, { schemas: { T } });
    assert.deepEqual([1, 2].map(() => call("POST", "/t", { id: "mine", product: "lamp" }).status), [201, 409]);
    assert.deepEqual(call("GET", "/t/mine").json, { id: "mine", product: "lamp" });
    assert.equal(call("POST", "/t", {}).json.id, "ex");
  });

  it("doesn't need the same names in both paths", async () => {
    const { parameters: _, ...rest } = item();
    const { call } = await mockOf({ "/shops/{shopId}/t": { parameters: [param("shopId")], post: post(ok()) }, "/shops/{shop}/t/{id}": { parameters: [param("shop"), param("id")], ...rest } }, { schemas: { T } });
    const { id } = call("POST", "/shops/s/t", { product: "lamp" }).json;
    assert.deepEqual([call("GET", `/shops/s/t/${id}`).json, call("GET", `/shops/r/t/${id}`).status], [{ id, product: "lamp" }, 404]);
  });

  it("is there for all operations at the same path", async () => {
    const view = (more: object) => [{ name: "view", in: "query", ...more }];
    const one = item();
    const { call } = await mockOf({ "/t/{id}": { ...one, get: { parameters: view({ schema: { enum: ["short"] } }), responses: { 200: ok() } } }, "/t/{id}?view=full": { parameters: [param("id")], get: { parameters: view({ required: true, schema: { const: "full" } }), responses: { 200: ok() } } } }, { schemas: { T } });
    assert.deepEqual(["", "?view=full"].map((q) => call("GET", `/t/a${q}`).status), [404, 404]);
    call("PUT", "/t/a", { product: "lamp" });
    assert.deepEqual(["", "?view=full"].map((q) => call("GET", `/t/a${q}`).json), [1, 2].map(() => ({ id: "a", product: "lamp" })));
  });

  it("is the same whatever the order in an allOf is", async () => {
    const parts = [{ type: "object", required: ["data"], properties: { data: ref("T") } }, { type: "object", properties: { data: { type: "object" }, ok: { type: "boolean" } } }];
    for (const allOf of [parts, [...parts].reverse()]) {
      const { call } = await mockOf({ "/t/{id}": item({ allOf }) }, { schemas: { T } });
      assert.deepEqual(call("PUT", "/t/a", { product: "lamp" }).json.data, { id: "a", product: "lamp" });
      assert.deepEqual(call("GET", "/t/a").json.data, { id: "a", product: "lamp" });
    }
  });

  it("keeps what is read-only next to a reference, and an id that the path doesn't mean", async () => {
    const Time = { type: "string" };
    const { call } = await mockOf({ "/t": { post: post(ok(ref("T"), { example: { id: "a", created: "now" } })) }, "/t/{id}": { ...item(), put: { requestBody: json(ref("T")), responses: { 200: ok() } } } }, { schemas: { Time, T: { type: "object", properties: { id: { type: "string" }, product: { type: "string" }, created: { ...ref("Time"), readOnly: true } } } } });
    call("POST", "/t", {});
    assert.deepEqual(call("PUT", "/t/a", { product: "desk" }).json, { id: "a", product: "desk", created: "now" });
    const User = { type: "object", properties: { id: { type: "string" }, username: { type: "string" } } };
    const users = await mockOf({ "/u/{user}": { ...item(ref("User")), parameters: [param("user")] } }, { schemas: { User } });
    assert.deepEqual(users.call("PUT", "/u/bob", { id: "17", username: "bob" }).json, { id: "17", username: "bob" });
    const moved = await mockOf({ "/t/{id}": item() }, { schemas: { T } });
    assert.match(told(moved.call("PUT", "/t/a", { id: "b" })).join(), /sets "id" to what the address says/);
  });

  it("has an id of its own for any step, and when a number gets longer", async () => {
    for (const id of [{ type: "integer", multipleOf: 10, readOnly: true }, { type: "string", pattern: "^T[0-9]+$", example: "T9" }]) {
      const { call } = await mockOf({ "/t": { post: post(ok()) }, "/t/{id}": item() }, { schemas: { T: { ...T, properties: { ...T.properties, id } } } });
      const made = Array.from({ length: 150 }, () => call("POST", "/t", {}));
      assert.deepEqual([new Set(made.map((m) => m.json.id)).size, made.flatMap(told)], [150, []], JSON.stringify(id));
    }
  });

  it("gets the 409 for an id that the client chose, whichever of the two is wrapped", async () => {
    const wrapped = { type: "object", required: ["data"], properties: { data: ref("T") } };
    const { call } = await mockOf({ "/t": { post: { ...post(ok(wrapped)), responses: { 201: ok(wrapped), 409: { description: "There" } } } }, "/t/{id}": item(wrapped) }, { schemas: { T } });
    assert.deepEqual([1, 2].map(() => call("POST", "/t", { id: "a", product: "p" }).status), [201, 409]);
  });

  it("has what was sent, also if the answer is shorter and has an example", async () => {
    const Long = { type: "object", properties: { ...T.properties, note: { type: "string" } } };
    const { call } = await mockOf({ "/t": { post: post(ok(ref("T"), { example: { id: "ex", product: "chair" } })) }, "/t/{id}": item(ref("Long")) }, { schemas: { T: { ...T, additionalProperties: false }, Long } });
    assert.deepEqual(call("POST", "/t", { product: "lamp", note: "n" }).json, { id: "ex", product: "lamp" });
    assert.deepEqual(call("GET", "/t/ex").json, { id: "ex", product: "lamp", note: "n" });
  });

  it("belongs to what the address says, however often it is put", async () => {
    const Order = { type: "object", properties: { id: { type: "string" }, shop: { type: "string" }, color: { type: "string" } } };
    const { parameters: _, ...rest } = item(ref("Order"));
    const { call } = await mockOf({ "/shops/{shop}/o/{id}": { parameters: [param("shop"), param("id")], ...rest } }, { schemas: { Order } });
    for (let i = 0; i < 3; i++) {
      const put = call("PUT", "/shops/s1/o/a", { id: "a", shop: "s2", color: "red" });
      assert.deepEqual([put.json, told(put).length], [{ id: "a", shop: "s1", color: "red" }, 1]);
    }
  });

  it("is shown in a type that the mock can write, if the client takes it", async () => {
    const { call } = await mockOf({ "/t/{id}": { ...item(), get: { responses: { 200: { description: "OK", content: { "text/plain": { example: "other" }, "application/json": { schema: ref("T") } } } } } } }, { schemas: { T } });
    call("PUT", "/t/a", { product: "lamp" });
    assert.deepEqual(call("GET", "/t/a", undefined, { accept: "text/plain, application/json;q=0.9" }).json, { id: "a", product: "lamp" });
  });
});

describe("mock with state: lists", () => {
  const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, product: { type: "string" }, secret: { type: "string", writeOnly: true } } };
  const param = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
  const ok = (schema: object, more: object = {}, headers: object = {}) => ({ 200: { description: "OK", headers, ...json(schema, more) } });
  const pathsOf = (list: object, more: object = {}) => ({
    "/t": { get: { responses: list, ...more }, post: { requestBody: json({ type: "object" }), responses: { 201: { description: "Made", ...json(ref("T")) } } } },
    "/t/{id}": { parameters: [param("id")], get: { responses: ok(ref("T")) }, put: { requestBody: json({ type: "object" }), responses: ok(ref("T")) }, delete: { responses: { 204: { description: "Gone" } } } },
  });
  const array = { type: "array", items: ref("T") };
  const object = (properties: object, required: string[] = []) => ({ type: "object", required, properties });

  it("have what was made, in this order, as it is now", async () => {
    const { call } = await mockOf(pathsOf(ok(array, { example: [{ id: "ex" }] })), { schemas: { T } });
    assert.deepEqual(call("GET", "/t").json, []);
    const [a, b, c] = ["a", "b", "c"].map((product) => call("POST", "/t", { product, secret: "s" }).json);
    assert.deepEqual(call("GET", "/t").json, [a, b, c]);
    call("PUT", `/t/${a.id}`, { product: "z" });
    call("DELETE", `/t/${b.id}`);
    assert.deepEqual(call("GET", "/t").json, [{ id: a.id, product: "z" }, c]);
    assert.deepEqual(call("GET", "/t", undefined, { prefer: "session=other" }).json, []);
    assert.deepEqual(call("GET", "/t", undefined, { prefer: "code=200" }).json, [{ id: "ex" }]);
  });

  it("are found in an object, and say that there is no next page", async () => {
    const page = object({ errors: { type: "array", items: object({ id: { type: "string" } }) }, items: array, total: { type: "integer" }, next: { type: "string" }, meta: object({ has_more: { type: "boolean" }, total_count: { type: "integer" }, next_cursor: { type: ["string", "null"] } }, ["next_cursor"]), limit: { type: "integer" } }, ["items", "errors"]);
    const example = { errors: [], items: [{ id: "ex" }], total: 57, next: "/t?page=2", meta: { has_more: true, total_count: 57, next_cursor: "abc" }, limit: 20 };
    const headers = { "X-Total-Count": { schema: { type: "integer" }, example: 57 }, Link: { schema: { type: "string" }, example: '</t?page=2>; rel="next"' } };
    const { call } = await mockOf(pathsOf(ok(page, { example }, headers)), { schemas: { T } });
    const made = call("POST", "/t", { product: "a" }).json;
    const list = call("GET", "/t");
    assert.deepEqual(list.json, { errors: [], items: [made], total: 1, meta: { has_more: false, total_count: 1, next_cursor: null }, limit: 20 });
    assert.deepEqual([list.headers["x-total-count"], list.headers["link"]], ["1", undefined]);
    // Without an example, all of it is made up
    const other = await mockOf(pathsOf(ok(page)), { schemas: { T } });
    const { items, total, next, meta } = other.call("GET", "/t").json;
    assert.deepEqual([items, total, next, meta?.has_more ?? false, meta?.next_cursor ?? null], [[], 0, undefined, false, null]);
  });

  it("are found deeper, and with items that are wrapped or shorter", async () => {
    const short = object({ id: { type: "string" } });
    for (const [schema, expected] of [
      [object({ data: object({ items: array }) }), (t: Json) => ({ data: { items: [t] } })],
      [{ type: "array", items: { ...short, additionalProperties: false } }, ({ id }: Json) => [{ id }]],
      [{ allOf: [object({ data: { type: "array" } }), object({ data: array })] }, (t: Json) => ({ data: [t] })],
    ] as const) {
      const { call } = await mockOf(pathsOf(ok(schema)), { schemas: { T } });
      const made = call("POST", "/t", { product: "a" }).json;
      assert.deepEqual(call("GET", "/t").json, expected(made), JSON.stringify(schema));
    }
    const wrapped = object({ data: ref("T") }, ["data"]);
    const item = { parameters: [param("id")], get: { responses: ok(wrapped) }, put: { requestBody: json({ type: "object" }), responses: ok(wrapped) } };
    for (const [items, expected] of [[ref("T"), { id: "a", product: "p" }], [wrapped, { data: { id: "a", product: "p" } }]] as const) {
      const { mock, call } = await mockOf({ "/t": { get: { responses: ok({ type: "array", items }) } }, "/t/{id}": item }, { schemas: { T } });
      assert.deepEqual(mock.remembers, [{ by: "PUT /t/{id}", at: "/t/{id}", lists: "GET /t" }]);
      call("PUT", "/t/a", { product: "p" });
      assert.deepEqual(call("GET", "/t").json, [expected]);
    }
  });

  it("have only what is below the same address", async () => {
    const { parameters: _, ...rest } = pathsOf(ok(array))["/t/{id}"];
    const { call } = await mockOf({ "/shops/{shop}/t": { parameters: [param("shop")], ...pathsOf(ok(array))["/t"] }, "/shops/{shopId}/t/{id}": { parameters: [param("shopId"), param("id")], ...rest } }, { schemas: { T } });
    const [a, b] = ["s", "s1"].map((shop) => call("POST", `/shops/${shop}/t`, { product: shop }).json);
    assert.deepEqual(["s", "s1", "s2"].map((shop) => call("GET", `/shops/${shop}/t`).json), [[a], [b], []]);
  });

  it("say what they can't do", async () => {
    const parameters = [{ name: "product", in: "query", schema: { type: "string" } }];
    const { call } = await mockOf(pathsOf(ok(array), { parameters }), { schemas: { T } });
    const made = ["a", "b"].map((product) => call("POST", "/t", { product }).json);
    const list = call("GET", "/t?product=a");
    assert.deepEqual([list.json, told(list)], [made, ["The mock lists all that the session made: it doesn't filter, sort or page"]]);
    assert.deepEqual(told(call("GET", "/t")), []);
    const strict = await mockOf(pathsOf(ok({ type: "array", items: { ...T, properties: { ...T.properties, product: { const: "a" } } } })), { schemas: { T } });
    strict.call("POST", "/t", { product: "b" });
    assert.equal(strict.call("GET", "/t").status, 200);
    const never = await mockOf(pathsOf(ok({ type: "array", items: { allOf: [ref("T"), { maxProperties: 0 }] } })), { schemas: { T } });
    never.call("POST", "/t", {});
    const none = never.call("GET", "/t");
    assert.deepEqual([none.json, told(none)], [[], ["1 of the resources don't fit the schema of the list, so they aren't in it"]]);
    // Not a list of these
    const names = await mockOf(pathsOf(ok({ type: "array", items: { type: "string" } })), { schemas: { T } });
    assert.deepEqual(names.mock.remembers, [{ by: "POST /t", at: "/t/{id}" }]);
  });

  it("have a limit", async () => {
    const { call } = await mockOf(pathsOf(ok(object({ items: array, total: { type: "integer" } }), { example: { items: [], total: 9 } })), { schemas: { T } });
    for (let i = 0; i < 1005; i++) call("POST", "/t", {});
    const list = call("GET", "/t");
    assert.deepEqual([list.json.items.length, list.json.total, told(list)], [1000, 1005, ["The session has 1005 resources there, and the mock lists the first 1000"]]);
  });

  it("have as many as the contract allows", async () => {
    for (const isIn of [false, true]) {
      const listOf = (more: object) => (isIn ? object({ items: { ...array, ...more } }, ["items"]) : { ...array, ...more });
      const read = (a: { json: Json }) => (isIn ? a.json.items : a.json);
      const most = await mockOf(pathsOf(ok(listOf({ maxItems: 2 }))), { schemas: { T } });
      const made = Array.from({ length: 5 }, () => most.call("POST", "/t", {}).json);
      const list = most.call("GET", "/t");
      assert.deepEqual([read(list), told(list)], [made.slice(0, 2), ["The contract allows 2 items in this list, so the mock leaves out 3"]]);
      const least = await mockOf(pathsOf(ok(listOf({ minItems: 1 }))), { schemas: { T } });
      assert.match(told(least.call("GET", "/t")).join(), /made up/);
      const one = least.call("POST", "/t", {}).json;
      assert.deepEqual([read(least.call("GET", "/t")), told(least.call("GET", "/t"))], [[one], []]);
    }
  });

  it("end for clients that follow pages, whatever the names are", async () => {
    const links = [{ rel: "self", href: "/t" }, { rel: "next", href: "/t?2" }];
    const example = { value: [], "@odata.count": 57, "@odata.nextLink": "/t?2", next_page_url: "/t?2", nextContinuationToken: "x", last: false, totalPages: 6, last_page: 6, links, _links: { self: "/t", next: { href: "/t?2" } } };
    const { call } = await mockOf(pathsOf(ok(object({ value: array }), { example }, { Link: { schema: { type: "string" }, example: '</t?1>; rel="prev", </t?2>; rel="next"' } })), { schemas: { T } });
    const list = call("GET", "/t");
    assert.deepEqual(list.json, { value: [], "@odata.count": 0, last: true, totalPages: 1, last_page: 1, links: [links[0]], _links: { self: "/t" } });
    assert.equal(list.headers["link"], '</t?1>; rel="prev"');
  });

  it("can have variants, and paths with a query", async () => {
    const closed = { ...T, additionalProperties: false };
    const summary = object({ id: { type: "string" }, kind: { const: "summary" } }, ["id", "kind"]);
    const { call } = await mockOf(pathsOf(ok({ oneOf: [{ type: "array", items: summary }, { type: "array", items: closed }] })), { schemas: { T: closed } });
    const made = call("POST", "/t", { product: "a" }).json;
    assert.deepEqual(call("GET", "/t").json, [made]);
    const paths = pathsOf(ok(array));
    const { get, post } = paths["/t"];
    const marked = await mockOf({ "/t": { post }, "/t?view={view}": { get }, "/t/{id}": paths["/t/{id}"] }, { schemas: { T } });
    const one = marked.call("POST", "/t", {}).json;
    assert.deepEqual(marked.call("GET", "/t").json, [one]);
  });

  it("don't show a resource with another id, and say when it is different", async () => {
    const ids = await mockOf(pathsOf(ok({ type: "array", items: object({ id: { type: "integer" } }) })), { schemas: { T } });
    ids.call("POST", "/t", {});
    assert.deepEqual([ids.call("GET", "/t").json, told(ids.call("GET", "/t"))], [[], ["1 of the resources don't fit the schema of the list, so they aren't in it"]]);
    const other = await mockOf(pathsOf(ok({ type: "array", items: object({ id: { type: "string" }, product: { type: "integer" } }) })), { schemas: { T } });
    const { id } = other.call("POST", "/t", { product: "a" }).json;
    const list = other.call("GET", "/t");
    assert.deepEqual([list.json[0].id, typeof list.json[0].product, told(list)], [id, "number", ["1 of the resources have values that don't fit the schema of the list, so they are different there"]]);
  });

  it("need no data that the mock can't make, and pass over what isn't wrapped", async () => {
    const Code = { ...T, required: ["id", "code"], properties: { ...T.properties, code: { type: "string", pattern: "^(?=a)[a-z]+$" } } };
    for (const schema of [array, object({ items: array }, ["items"])]) {
      const paths = pathsOf(ok(schema));
      const post = { ...paths["/t"].post, responses: { 201: { description: "Made", ...json(ref("T"), { example: { id: "a", code: "abc" } }) } } };
      const { call } = await mockOf({ ...paths, "/t": { ...paths["/t"], post } }, { schemas: { T: Code } });
      call("POST", "/t", { code: "abcd" });
      const list = call("GET", "/t");
      assert.deepEqual([list.status, schema === array ? list.json : list.json.items], [200, [{ id: "a", code: "abcd" }]]);
    }
    const wrapped = object({ data: ref("T") }, ["data"]);
    const text = { post: { responses: { 201: { description: "Made", ...json({ type: "string" }, { example: "abc" }), links: { l: { operationId: "getT", parameters: { id: "$response.body" } } } } } }, get: { responses: ok(array) } };
    const { call } = await mockOf({ "/t": text, "/t/{id}": { parameters: [param("id")], get: { operationId: "getT", responses: ok(wrapped) } } }, { schemas: { T } });
    call("POST", "/t");
    assert.equal(call("GET", "/t").status, 200);
  });

  it("end in headers and in text, or the log says that they may not", async () => {
    const page = object({ items: array, total: { type: "string", format: "int64" }, pages: { type: "string" }, next_page: { type: "integer" } }, ["items", "next_page"]);
    const headers = { "X-Has-More": { schema: { type: "boolean" }, example: true }, "X-Last-Page": { schema: { type: "integer" }, example: 6 } };
    const { call } = await mockOf(pathsOf(ok(page, { example: { items: [], total: "57", pages: "6", next_page: 2 } }, headers)), { schemas: { T } });
    const list = call("GET", "/t");
    assert.deepEqual(list.json, { items: [], total: "0", pages: "1", next_page: 2 });
    assert.deepEqual([list.headers["x-has-more"], list.headers["x-last-page"]], ["false", "1"]);
    assert.deepEqual(told(list), ['The contract doesn\'t let the mock say that this is the last page: "next_page" may lead to another one']);
  });

  it("are the ones most like the resource, at any depth", async () => {
    const errors = { type: "array", items: object({ id: { type: "string" }, message: { type: "string" } }) };
    const { call } = await mockOf(pathsOf(ok(object({ errors, data: object({ items: array }) }), { example: { errors: [], data: { items: [] } } })), { schemas: { T } });
    const made = call("POST", "/t", { product: "a" }).json;
    assert.deepEqual(call("GET", "/t").json, { errors: [], data: { items: [made] } });
  });

  it("hide what a GET of the resource hides, also deeper", async () => {
    const customer = (more: object = {}) => ({ customer: object({ name: { type: "string" }, ...more }) });
    const Full = { ...T, properties: { ...T.properties, ...customer({ taxId: { type: "string", writeOnly: true } }) } };
    const { call } = await mockOf(pathsOf(ok({ type: "array", items: object({ ...T.properties, ...customer() }) })), { schemas: { T: Full } });
    const { id } = call("POST", "/t", {}).json;
    call("PUT", `/t/${id}`, { customer: { name: "n", taxId: "secret" } });
    assert.deepEqual(call("GET", "/t").json, [{ id, customer: { name: "n" } }]);
    assert.deepEqual(told(call("GET", "/t")), []);
  });
});

describe("mock with state: requests that are sent again", () => {
  const KEY = { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } };
  const paths = (parameters: object[], more: object = {}) => ({ ...PATHS, "/orders": { ...PATHS["/orders"], post: { ...PATHS["/orders"].post, parameters, ...more } } });
  const send = { product: "lamp" };

  it("get the first answer again with the same key", async () => {
    const { call } = await mockOf(paths([KEY]));
    const post = (key: string, more: Record<string, string> = {}, query = "") => call("POST", `/orders${query}`, send, { "idempotency-key": key, ...more });
    const first = post("a", { prefer: "no-answer" });
    const again = post("a");
    assert.equal(first.dropped, true);
    assert.deepEqual([again.status, again.json, again.headers["idempotent-replayed"], again.dropped], [201, first.json, "true", undefined]);
    assert.deepEqual(post("a", {}, "?__seed=5").json, first.json);
    assert.equal(call("GET", "/orders").json.length, 1);
    const other = post("b");
    assert.notEqual(other.json.id, first.json.id);
    assert.equal(other.headers["idempotent-replayed"], undefined);
    assert.equal(post("a", { prefer: "session=x" }).headers["idempotent-replayed"], undefined);
    // Also when it is gone
    call("DELETE", `/orders/${first.json.id}`);
    assert.deepEqual([post("a").json, call("GET", `/orders/${first.json.id}`).status], [first.json, 404]);
  });

  it("are refused if they are different, with the contract's own answer if it has one", async () => {
    const own = { 422: { description: "Used", ...json({ type: "object", required: ["code"], properties: { code: { const: "KEY_USED" } } }) } };
    for (const [responses, body] of [[{}, undefined], [own, { code: "KEY_USED" }]] as const) {
      const { call } = await mockOf(paths([KEY], { responses: { ...PATHS["/orders"].post.responses, ...responses } }));
      call("POST", "/orders", send, { "idempotency-key": "a" });
      const other = call("POST", "/orders", { product: "desk" }, { "idempotency-key": "a" });
      assert.equal(other.status, 422);
      assert.match(other.reason ?? "", /the same "Idempotency-Key"/);
      if (body !== undefined) assert.deepEqual(other.json, body);
      assert.equal(call("GET", "/orders").json.length, 1);
    }
  });

  it("are refused with the reason in the contract's own answer, instead of a made up text", async () => {
    const schema = { type: "object", required: ["detail"], properties: { status: { type: "integer" }, detail: { type: "string" } } };
    const problem = (example?: object) => ({ content: { "application/json": { schema, ...(example !== undefined ? { example } : {}) } } });
    const ask = async (example?: object) => {
      const responses = { ...PATHS["/orders"].post.responses, 422: { description: "Used", ...problem(example) } };
      const at = paths([KEY], { responses });
      const one = at["/orders/{orderId}"];
      const { call } = await mockOf({ ...at, "/orders/{orderId}": { ...one, get: { ...one.get, responses: { ...one.get.responses, 404: { description: "None", ...problem(example) } } } } });
      call("POST", "/orders", send, { "idempotency-key": "a" });
      const used = call("POST", "/orders", { product: "desk" }, { "idempotency-key": "a" });
      const gone = call("GET", "/orders/nope");
      assert.deepEqual([used.headers["x-mock-issues"], gone.headers["x-mock-issues"]], [undefined, undefined], "nothing is wrong in the request itself");
      return [used.json, gone.json];
    };
    const used = { status: 422, detail: 'another request had the same "Idempotency-Key", and only the same request can have it again' };
    const [first, gone] = await ask();
    assert.deepEqual([first.detail, gone.detail], [used.detail, "the session has no such resource"]);
    // The example of a 404 is about just that, and one of a 422 is about any mistake
    const example = { status: 404, detail: "No such order" };
    assert.deepEqual(await ask(example), [used, example]);
    // Described without a body
    const { call } = await mockOf({ ...PATHS, "/orders/{orderId}": { ...PATHS["/orders/{orderId}"], get: { operationId: "getOrder", responses: { 200: { description: "OK", ...json({}) }, 404: { description: "None" } } } } });
    const bare = call("GET", "/orders/nope");
    assert.deepEqual([bare.status, bare.headers["content-type"], bare.json], [404, "application/problem+json", { title: "Not found", status: 404, detail: "the session has no such resource" }]);
  });

  it("can have the key in the query or the body, but only if the contract has it", async () => {
    const count = async (at: object, query: string, body: object, headers: Record<string, string> = {}) => {
      const { call } = await mockOf(at);
      for (let i = 0; i < 2; i++) assert.equal(call("POST", `/orders${query}`, body, headers).status, 201);
      return call("GET", "/orders").json.length;
    };
    const token = { requestBody: json({ type: "object", properties: { clientToken: { type: "string" }, product: { type: "string" } } }) };
    assert.equal(await count(paths([{ ...KEY, in: "query", name: "idempotency_key" }]), "?idempotency_key=a", send), 1);
    assert.equal(await count(paths([], token), "", { ...send, clientToken: "a" }), 1);
    assert.equal(await count(paths([], token), "", send), 2);
    assert.equal(await count(paths([]), "", { ...send, clientToken: "a" }, { "idempotency-key": "a" }), 2);
  });

  it("are new ones after an error", async () => {
    const { call } = await mockOf(paths([KEY]));
    assert.equal(call("POST", "/orders", { product: 1 }, { "idempotency-key": "a" }).status, 422);
    assert.deepEqual([1, 2].map(() => call("POST", "/orders", send, { "idempotency-key": "a" }).headers["idempotent-replayed"]), [undefined, "true"]);
  });

  it("can be a form or large, and have other names that look like a key", async () => {
    const form = { requestBody: { content: { "multipart/form-data": { schema: { type: "object" } } } } };
    const uploads = await mockOf(paths([{ ...KEY, name: "Idempotency-Key-TTL", required: false }, KEY], form));
    const found = uploads.mock.find("POST", "/orders");
    assert.ok(found !== undefined && "answer" in found);
    const upload = (boundary: string, value: string, key = "a") => found.answer({ path: "/orders", query: "", headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "idempotency-key": key, "idempotency-key-ttl": "3600" }, body: `--${boundary}\r\nContent-Disposition: form-data; name="x"\r\n\r\n${value}\r\n--${boundary}--\r\n` });
    assert.deepEqual([upload("one", "1"), upload("two", "1"), upload("three", "2"), upload("four", "2", "b")].map((a) => [a.status, a.headers["idempotent-replayed"]]), [[201, undefined], [201, "true"], [422, undefined], [201, undefined]]);

    const token = { requestBody: json({ type: "object", properties: { clientToken: { type: "string" }, product: { type: "string" } } }) };
    const large = await mockOf(paths([], token));
    for (let i = 0; i < 2; i++) large.call("POST", "/orders", { idempotencyNote: "x", clientToken: "a", product: "p".repeat(100_001) });
    assert.equal(large.call("GET", "/orders").json.length, 1);
  });

  it("can be a form of Swagger 2.0", async () => {
    const T = { type: "object", properties: { id: { type: "string" } } };
    const doc = { swagger: "2.0", info: { title: "A", version: "1" }, paths: { "/t": { post: { consumes: ["application/x-www-form-urlencoded"], parameters: ["clientToken", "product"].map((name) => ({ name, in: "formData", type: "string" })), responses: { 201: { description: "Made", schema: T } } } }, "/t/{id}": { parameters: [{ name: "id", in: "path", required: true, type: "string" }], get: { responses: { 200: { description: "OK", schema: T } } } } } };
    const { mock } = await mockOf({}, { doc, version: "2.0" });
    const found = mock.find("POST", "/t");
    assert.ok(found !== undefined && "answer" in found);
    const post = (body: string) => found.answer({ path: "/t", query: "", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    assert.deepEqual(["clientToken=a&product=lamp", "clientToken=a&product=lamp", "product=lamp"].map((b) => post(b).headers["idempotent-replayed"]), [undefined, "true", undefined]);
  });

  it("count for every POST, and fit the contract as it is now", async () => {
    const pay = (required: string[] = []) => ({ "/payments": { post: { parameters: [KEY], requestBody: json({ type: "object" }), responses: { 200: { description: "Paid", ...json({ type: "object", required, properties: { amount: { type: "integer" }, currency: { type: "string" } }, additionalProperties: false }, { example: Object.fromEntries([["amount", 5], ...required.map((name) => [name, "EUR"])]) }) } } } } });
    const { call, all } = await mockOf(pay());
    const post = (amount: number) => call("POST", "/payments", { amount }, { "idempotency-key": "a" });
    assert.deepEqual([post(5), post(5), post(9)].map((a) => [a.status, a.headers["idempotent-replayed"]]), [[200, undefined], [200, "true"], [422, undefined]]);
    const changed = await mockOf(pay(["currency"]));
    changed.all.set("default", all.get("default")!);
    const again = changed.call("POST", "/payments", { amount: 5 }, { "idempotency-key": "a" });
    assert.deepEqual([again.json, again.headers["idempotent-replayed"]], [{ amount: 5, currency: "EUR" }, undefined]);
  });

  it("get the same media type again, and a flag is no key", async () => {
    const body = (name: string) => ({ schema: { type: "object", required: [name], properties: { [name]: { type: "integer" } } } });
    const content = { "application/vnd.a.v1+json": body("total"), "application/vnd.a.v2+json": body("amount"), "text/plain": { example: "12345" } };
    const flag = { name: "idempotent", in: "query", schema: { type: "boolean" } };
    const { call } = await mockOf({ "/payments": { post: { parameters: [{ ...KEY, required: false }, flag], requestBody: json({ type: "object" }), responses: { 200: { description: "Paid", content } } } } });
    for (const accept of Object.keys(content)) {
      const [first, again] = [1, 2].map(() => call("POST", "/payments", {}, { accept, "idempotency-key": accept })) as [Json, Json];
      assert.deepEqual([again.body, again.headers["content-type"], again.headers["idempotent-replayed"]], [first.body, accept, "true"]);
    }
    assert.deepEqual([5, 9].map((amount) => call("POST", "/payments?idempotent=true", { amount }).status), [200, 200]);
  });
});

describe("mock with state: JSON Patch", () => {
  const patch = { "content-type": "application/json-patch+json" };

  it("changes the resource, or nothing of it", async () => {
    const { call } = await mockOf();
    const { json: made } = call("POST", "/orders", { product: "lamp", count: 7, note: "n", address: { city: "Bonn", zip: "1" } });
    const at = `/orders/${made.id}`;
    const ok = call("PATCH", at, [{ op: "test", path: "/count", value: 7 }, { op: "replace", path: "/address/zip", value: "2" }, { op: "remove", path: "/note" }], patch);
    const { note: _, ...rest } = made;
    assert.deepEqual([ok.status, ok.json, told(ok)], [200, { ...rest, address: { city: "Bonn", zip: "2" } }, []]);
    assert.deepEqual(call("GET", at).json, ok.json);

    const refused: [number, object, RegExp][] = [
      [409, { op: "test", path: "/count", value: 8 }, /operation 2: "\/count" has another value/],
      [409, { op: "remove", path: "/none" }, /operation 2: there is nothing at "\/none"/],
      [422, { op: "turn", path: "/count" }, /operation 2: "op" has to be/],
      [422, { op: "replace", path: "/count", value: "many" }, /wouldn't fit the contract: "\/count": /],
      [422, { op: "remove", path: "/product" }, /wouldn't fit the contract: .*"product"/],
      [422, { op: "replace", path: "", value: 5 }, /has to stay an object/],
    ];
    for (const [status, operation, reason] of refused) {
      const r = call("PATCH", at, [{ op: "replace", path: "/address/city", value: "Kiel" }, operation], patch);
      assert.equal(r.status, status, JSON.stringify(operation));
      assert.match(r.reason ?? "", reason);
      assert.deepEqual(call("GET", at).json, ok.json);
    }
    const readOnly = call("PATCH", at, [{ op: "add", path: "/created", value: "2020-01-01T00:00:00Z" }], patch);
    assert.deepEqual([readOnly.status, /"\/created" is read-only/.test(readOnly.reason ?? ""), call("GET", at).json], [422, true, ok.json]);
    const many = call("PATCH", at, Array.from({ length: 1001 }, () => ({ op: "test", path: "/count", value: 7 })), patch);
    assert.deepEqual([many.status, /takes at most 1000 operations/.test(many.reason ?? "")], [422, true]);
  });

  it("is about what a wrapper has, with or without its name", async () => {
    const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" } } };
    const wrapped = json({ type: "object", required: ["data"], properties: { data: ref("T") } });
    const ok = (status: number) => ({ responses: { [status]: { description: "OK", ...wrapped } } });
    const { call } = await mockOf({ "/t": { post: { requestBody: json({ type: "object" }), ...ok(201) } }, "/t/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], get: ok(200), patch: { requestBody: { content: { "application/json-patch+json": { schema: { type: "array" } } } }, ...ok(200) } } }, { schemas: { T } });
    const { id } = call("POST", "/t", { name: "a" }).json.data;
    assert.deepEqual(call("PATCH", `/t/${id}`, [{ op: "replace", path: "/data/name", value: "b" }], patch).json, { data: { id, name: "b" } });
    assert.deepEqual(call("PATCH", `/t/${id}`, [{ op: "replace", path: "/name", value: "c" }], patch).json, { data: { id, name: "c" } });
    assert.deepEqual(call("GET", `/t/${id}`).json, { data: { id, name: "c" } });
    // The whole can be the resource or what is around it, but its id stays
    assert.deepEqual(call("PATCH", `/t/${id}`, [{ op: "replace", path: "", value: { data: { id, name: "d" } } }], patch).json, { data: { id, name: "d" } });
    const moved = call("PATCH", `/t/${id}`, [{ op: "replace", path: "", value: { id: "other", name: "e" } }], patch);
    assert.deepEqual([moved.json, told(moved).length], [{ data: { id, name: "e" } }, 1]);
  });

  const one = (T: object, schema: object = ref("T")) => mockOf({ "/t/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], get: { responses: { 200: { description: "OK", ...json(schema) } } }, patch: { requestBody: { content: { "application/json-patch+json": { schema: { type: "array" } } } }, responses: { 200: { description: "OK", ...json(schema) } } }, put: { requestBody: json({ type: "object" }), responses: { 200: { description: "OK", ...json(schema) } } } } }, { schemas: { T } });

  it("changes the resource where what is around it has the same name", async () => {
    const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, status: { type: "string" } } };
    const { call } = await one(T, { type: "object", required: ["data"], properties: { status: { type: "string" }, meta: { type: "object", properties: { n: { type: "integer" } } }, data: ref("T") } });
    call("PUT", "/t/a", { status: "outer", meta: { n: 1 }, data: { status: "inner" } });
    assert.deepEqual(call("PATCH", "/t/a", [{ op: "replace", path: "/status", value: "S" }], patch).json, { status: "outer", meta: { n: 1 }, data: { id: "a", status: "S" } });
    assert.deepEqual(call("PATCH", "/t/a", [{ op: "replace", path: "/meta/n", value: 2 }], patch).json, { status: "outer", meta: { n: 2 }, data: { id: "a", status: "S" } });
    // Also if it isn't there yet
    call("PUT", "/t/b", { data: { status: "inner" } });
    assert.deepEqual(call("PATCH", "/t/b", [{ op: "add", path: "/meta", value: { n: 1 } }], patch).json, { data: { id: "b", status: "inner" }, meta: { n: 1 } });
  });

  it("refuses new mistakes, whatever was wrong before, and what is read-only deeper", async () => {
    const T = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, count: { type: "integer" }, by: { type: "object", properties: { at: { type: "string", readOnly: true }, who: { type: "string" } } } }, minProperties: 5 };
    const { call, all } = await one(T);
    call("PUT", "/t/a", { name: "a" });
    all.get("default")?.kept.set('["/t/{id}","a"]', JSON.stringify({ id: "a", name: "a", by: { at: "x", who: "y" } }));
    const wrong = call("PATCH", "/t/a", [{ op: "replace", path: "/name", value: 5 }, { op: "add", path: "/count", value: 1 }], patch);
    assert.deepEqual([wrong.status, /"\/name": /.test(wrong.reason ?? "")], [422, true]);
    assert.match(call("PATCH", "/t/a", [{ op: "replace", path: "/by/at", value: "z" }], patch).reason ?? "", /"\/by\/at" is read-only/);
    assert.equal(call("PATCH", "/t/a", [{ op: "replace", path: "/by/who", value: "z" }], patch).status, 200);
    assert.deepEqual(JSON.parse(all.get("default")?.kept.get('["/t/{id}","a"]') ?? "").by, { at: "x", who: "z" });
  });
});

describe("mock with state: an id only in Location", () => {
  const T = (id: object = { type: "string", format: "uuid" }, more: object = {}) => ({ type: "object", required: ["id", "name"], properties: { id: { ...id, ...more }, name: { type: "string" } } });
  const paths = (location: object = { type: "string" }, { status = "201", schema = ref("T") as object, id = { type: "string" } as object, ...more }: Json = {}) => ({
    "/t": { get: { responses: { 200: { description: "OK", ...json({ type: "array", items: ref("T") }) } } }, post: { requestBody: json({ type: "object" }), responses: { [status]: { description: "Made", headers: { location: { schema: location } }, ...more } } } },
    "/t/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: id }], get: { responses: { 200: { description: "OK", ...json(schema) } } } },
  });

  it("is made as the resource has it, and leads to what was sent", async () => {
    const { mock, call } = await mockOf(paths(), { schemas: { T: T() } });
    assert.deepEqual(mock.remembers, [{ by: "POST /t", at: "/t/{id}", lists: "GET /t" }]);
    const made = ["a", "b"].map((name) => ({ name, at: call("POST", "/t", { name }) }));
    for (const { name, at } of made) {
      const where = at.headers["location"] ?? "";
      assert.match(where, /^\/t\/[\da-f]{8}-[\da-f-]{27}$/);
      assert.deepEqual([at.status, told(at), call("GET", where).json], [201, [], { id: where.slice(3), name }]);
    }
    assert.notEqual(made[0]?.at.headers["location"], made[1]?.at.headers["location"]);
    assert.deepEqual(call("GET", "/t").json.map((t: Json) => t.name), ["a", "b"]);
  });

  it("is another one each time, whatever its type is", async () => {
    for (const id of [{ type: "integer", minimum: 1, maximum: 3 }, { type: "string", enum: ["x", "y", "z"] }, { type: "string", pattern: "^A-\\d{4}$" }]) {
      const { call } = await mockOf(paths(undefined, { id }), { schemas: { T: T(id) } });
      const made = [1, 2].map(() => call("POST", "/t", { name: "a" }).headers["location"] ?? "");
      assert.equal(new Set(made).size, 2, made.join());
      for (const where of made) assert.equal(String(call("GET", where).json.id), where.slice(3));
    }
    // The resource can have no id of its own, or say nothing about it
    const bare = await mockOf(paths(undefined, { schema: { type: "object", properties: { name: { type: "string" } } }, id: { type: "integer" } }), { schemas: { T: T() } });
    const where = bare.call("POST", "/t", { name: "a" }).headers["location"] ?? "";
    assert.match(where, /^\/t\/-?\d+$/);
    assert.deepEqual(bare.call("GET", where).json, { name: "a" });
  });

  it("can be the client's, unless it can't send one", async () => {
    const own = await mockOf(paths(), { schemas: { T: T({ type: "string" }) } });
    assert.equal(own.call("POST", "/t", { id: "mine", name: "a" }).headers["location"], "/t/mine");
    assert.match(told(own.call("POST", "/t", { id: "mine", name: "b" })).join(), /had this resource already/);
    assert.equal(own.call("GET", "/t/mine").json.name, "b");
    const made = await mockOf(paths(), { schemas: { T: T({ type: "string" }, { readOnly: true }) } });
    const where = made.call("POST", "/t", { id: "mine", name: "a" }).headers["location"] ?? "";
    assert.notEqual(where, "/t/mine");
    assert.equal(made.call("GET", where).json.id, where.slice(3));
  });

  it("fits the resource and its path, or nothing is remembered", async () => {
    // The client's doesn't fit, so another one is made
    const uuid = await mockOf(paths(), { schemas: { T: T() } });
    const where = uuid.call("POST", "/t", { id: "mine", name: "a" }).headers["location"] ?? "";
    assert.match(where, /^\/t\/[\da-f-]{36}$/);
    assert.equal(uuid.call("GET", where).json.id, where.slice(3));
    const number = await mockOf(paths(undefined, { id: { type: "integer" } }), { schemas: { T: T({ type: "string" }) } });
    const at = number.call("POST", "/t", { name: "a" }).headers["location"] ?? "";
    assert.match(at, /^\/t\/-?\d+$/);
    assert.equal(number.call("GET", at).json.id, at.slice(3));
    const none = await mockOf(paths(undefined, { id: { type: "string", pattern: "^ORD-\\d{4}$" } }), { schemas: { T: T() } });
    assert.match(told(none.call("POST", "/t", { name: "a" })).join(), /can't make an id/);
    assert.deepEqual(none.call("GET", "/t").json, []);
  });

  it("is in the resource, whatever the path calls it, and what was sent takes the place of an example", async () => {
    const all = paths() as Json;
    const named = await mockOf({ "/t": all["/t"], "/t/{thing}": { ...all["/t/{id}"], parameters: [{ name: "thing", in: "path", required: true, schema: { type: "string" } }] } }, { schemas: { T: T({ type: "string" }, { readOnly: true }) } });
    const where = named.call("POST", "/t", { id: "mine", name: "a" }).headers["location"] ?? "";
    assert.equal(named.call("GET", where).json.id, where.slice(3));

    const schema = { type: "object", properties: { name: { type: "string" } } };
    const { call } = await mockOf(paths(undefined, { schema, ...json(schema, { example: { name: "example" } }) }), { schemas: { T: T() } });
    const made = call("POST", "/t", { name: "mine" });
    assert.deepEqual([made.json, call("GET", made.headers["location"] ?? "").json], [{ name: "mine" }, { name: "mine" }]);
  });

  it("isn't made for another address, or for what is still to be done", async () => {
    const other = await mockOf(paths({ type: "string", pattern: "^https:" }), { schemas: { T: T() } });
    assert.match(told(other.call("POST", "/t", { name: "a" })).join(), /doesn't allow the address of the new resource as Location/);
    assert.deepEqual(other.call("GET", "/t").json, []);
    // Then a PUT still can
    const put = paths({ type: "string", pattern: "^https:" }) as Json;
    put["/t/{id}"].put = { requestBody: json({ type: "object" }), responses: { 200: { description: "OK", ...json(ref("T")) } } };
    assert.equal((await mockOf(put, { schemas: { T: T({ type: "string" }) } })).call("PUT", "/t/x", { name: "a" }).status, 200);
    const later = await mockOf(paths(undefined, { status: "202" }), { schemas: { T: T() } });
    assert.deepEqual(later.mock.remembers, []);
  });
});
