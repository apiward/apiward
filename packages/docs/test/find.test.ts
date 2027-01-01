import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryHost } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { within } from "../../engine/test/cpu-time.ts";
import { Finder } from "../src/find.ts";

const info = { title: "A", version: "1" };
const finder = async (api: object) => {
  const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info, ...api }) }));
  return new Finder(openapiPack.docs!(graph, "3.1.0"));
};
const json = (schema: object) => ({ content: { "application/json": { schema } } });
const text = (description = "") => ({ type: "string", description });
const SHOP = {
  paths: {
    "/orders": {
      get: { operationId: "listOrders", description: "All of the orders", parameters: [{ name: "limit", in: "query", description: "How many of them", schema: { type: "integer" } }], responses: { 200: { description: "A page of them", headers: { "X-Total": { schema: text("Number of all") } }, ...json({ type: "array", items: { $ref: "#/components/schemas/Order" } }) }, 429: { description: "Too often" } } },
      post: { requestBody: json({ $ref: "#/components/schemas/Order" }), responses: {} },
    },
  },
  components: { schemas: {
    Order: { type: "object", properties: { customerId: text("Who pays"), state: { enum: ["open", "shipped"] }, payment: { oneOf: [{ type: "object", properties: { iban: text() } }, { type: "string" }] }, parent: { $ref: "#/components/schemas/Order" } } },
    Deep: text(),
  } },
};
const brief = async (api: object, words: string) => (await (await finder(api)).find(words)).hits.map((h) => [h.index, h.where, h.text, h.steps.join("/")]);

describe("finding text inside operations", () => {
  it("finds names, values and texts, and says where", async () => {
    assert.deepEqual(await brief(SHOP, "CustomerID"), [[0, "200 · customerId", undefined, "response:200/media:0/p:customerId"], [1, "Body · customerId", undefined, "body/media:0/p:customerId"]]);
    assert.deepEqual(await brief(SHOP, "limit"), [[0, "query limit", undefined, "param:query:limit"]]);
    assert.deepEqual(await brief(SHOP, "x-total"), [[0, "200 · header X-Total", undefined, "response:200/header:X-Total"]]);
    assert.deepEqual(await brief(SHOP, "429"), [[0, "429", undefined, "response:429"]]);
    assert.deepEqual(await brief(SHOP, "all orders"), [[0, "Description", "All of the orders", ""]]);
    assert.deepEqual(await brief(SHOP, "listorders"), [[0, "listOrders", undefined, ""]]);
    assert.deepEqual((await brief(SHOP, "shipped"))[1], [1, "Body · state", '"open" "shipped"', "body/media:0/p:state"]);
    assert.deepEqual((await brief(SHOP, "iban"))[1], [1, "Body · payment · iban", undefined, "body/media:0/p:payment/v:0:0/p:iban"]);
    assert.deepEqual([await brief(SHOP, "nothing like it"), await brief(SHOP, "  ")], [[], []]);
  });

  it("has names first, then texts, and one line for each operation", async () => {
    const op = (properties: object) => ({ post: { requestBody: json({ type: "object", properties }), responses: {} } });
    const api = { paths: { "/a": op({ x: text("the code"), y: text("a code") }), "/b": op({ codeName: text() }), "/c": op({ code: text() }) } };
    const { hits } = await (await finder(api)).find("code");
    assert.deepEqual(hits.map((h) => [h.index, h.places]), [[2, 1], [1, 1], [0, 2]]);
  });

  it("finds what is deep inside, also in a schema that leads to itself", async () => {
    let schema: object = { type: "object", properties: { treasure: text() } };
    for (let i = 9; i > 0; i--) schema = { type: "object", properties: { [`l${i}`]: schema } };
    const [hit] = await brief({ paths: { "/a": { post: { requestBody: json(schema), responses: {} } } } }, "treasure");
    assert.equal(hit?.[1], `Body · ${Array.from({ length: 9 }, (_, i) => `l${i + 1}`).join(" · ")} · treasure`);
  });

  it("takes signs of patterns as they are, and shows the text around the words", async () => {
    const description = `${"before ".repeat(40)}costs (.*) $5${" after".repeat(40)}`;
    const api = { paths: { "/a": { get: { description, responses: {} } } } };
    assert.match(String((await brief(api, "(.*) $5"))[0]?.[2]), /^….*costs \(\.\*\) \$5 after.*…$/);
    assert.deepEqual(await brief(api, "c.sts"), []);
  });

  it("finds the text of one of very many fields", async () => {
    const properties = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`p${i}`, text(`Number ${i}.`)]));
    const api = { paths: { "/a": { post: { requestBody: json({ type: "object", properties }), responses: {} } } } };
    assert.deepEqual((await brief(api, "p399 number")).map((h) => h[1]), ["Body · p399"]);
    assert.deepEqual(await brief(api, "number 399."), [[0, "Body · p399", "Number 399.", "body/media:0/p:p399"]]);
  });

  it("stays small when many fields share a long text", async () => {
    const long = `${"long text ".repeat(10_000)}`;
    const properties = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`p${i}`, { $ref: "#/components/schemas/Long" }]));
    const all = await finder({ paths: { "/a": { post: { requestBody: json({ type: "object", properties }), responses: {} } } }, components: { schemas: { Long: text(long) } } });
    const start = process.cpuUsage();
    const { hits, partial } = await all.find("p7");
    const { user, system } = process.cpuUsage(start);
    assert.deepEqual([hits.map((h) => h.where), partial], [["Body · p7"], true]);
    within((user + system) / 1000, 10_000, "the first search");
  });

  it("tries again after it failed", async () => {
    const graph = await openapiPack.assemble("mem:///a.json", new MemoryHost({ "mem:///a.json": JSON.stringify({ openapi: "3.1.0", info, ...SHOP }) }));
    const docs = openapiPack.docs!(graph, "3.1.0");
    let fails = true;
    const once = new Finder({ ...docs, overview: () => docs.overview(), schema: (key) => docs.schema(key), writtenAt: (i) => docs.writtenAt(i), operation: (i) => {
      if (fails) throw new Error("not now");
      return docs.operation(i);
    } });
    await assert.rejects(once.find("limit"), /not now/);
    fails = false;
    assert.equal((await once.find("limit")).hits.length, 1);
  });

  it("stays fast and says so when a description is too large to search all of it", async () => {
    const properties = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`p${i}`, text("some text that is shared")]));
    const paths = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`/p${i}`, { post: { requestBody: json({ $ref: "#/components/schemas/S" }), responses: {} } }]));
    const all = await finder({ paths, components: { schemas: { S: { type: "object", properties } } } });
    const start = process.cpuUsage();
    const found = await all.find("p4999");
    const { user, system } = process.cpuUsage(start);
    assert.deepEqual([found.partial, found.hits.length, found.more > 0], [true, 50, true]);
    within((user + system) / 1000, 20_000, "the first search");
  });
});
