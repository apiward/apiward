/** Every command has to find the same operations when a path has a $ref and more next to it. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { diffApis, MemoryHost } from "@apiward/engine";
import { compareWithGateway, openapiPack } from "../src/index.ts";

const VERSION = "3.0.3";
const URI = "mem:///a.json";
const op = (operationId: string) => ({ operationId, responses: { 200: { description: "OK" } } });
const hostOf = (paths: object, files: Readonly<Record<string, object>>) =>
  new MemoryHost(Object.fromEntries(Object.entries({ "a.json": { openapi: VERSION, info: { title: "A", version: "1" }, paths }, ...files }).map(([name, value]) => [`mem:///${name}`, JSON.stringify(value)])));

const split = hostOf({ "/p": { $ref: "x.json", post: op("made"), put: op("near") } }, { "x.json": { $ref: "y.json", get: op("got"), put: op("hidden") }, "y.json": { delete: op("gone") } });
const whole = hostOf({ "/p": { post: op("made"), put: op("near"), get: op("got"), delete: op("gone") } }, {});
const ALL = ["DELETE /p", "GET /p", "POST /p", "PUT /p"];
const load = (host: MemoryHost) => openapiPack.assemble(URI, host);

describe("a path with a $ref and more next to it, in every command", () => {
  for (const [name, host] of [["in one piece", whole], ["split up", split]] as const) {
    it(`has all operations ${name}`, async () => {
      const graph = await load(host);
      const label = (o: { readonly method: string; readonly path: string }) => `${o.method} ${o.path}`;
      const mock = openapiPack.mock!(graph, VERSION, { seed: 1, invalidStatus: 422 });
      const required: string[] = [];
      openapiPack.attributes!(graph, VERSION, (o) => required.push(label(o)), assert.fail, new Set(["paths"]));
      const found: Record<string, readonly string[]> = {
        required,
        tools: openapiPack.tools!(graph, VERSION)!.tools.map((t) => t.operation),
        cases: openapiPack.cases!(graph, VERSION, 1).operations.map(label),
        traffic: openapiPack.traffic!(graph, VERSION).operations.map((o) => o.label),
        docs: openapiPack.docs!(graph, VERSION).overview().operations.map(label),
        // The path itself is in there too, as it can refer to something
        references: openapiPack.references!(graph, VERSION).uses.map((u) => u.name).filter((name) => name !== "/p"),
        mock: ["DELETE", "GET", "PATCH", "POST", "PUT"].filter((m) => { const f = mock.find(m, "/p"); return f !== undefined && !("allow" in f); }).map((m) => `${m} /p`),
      };
      for (const [command, operations] of Object.entries(found)) assert.deepEqual([...operations].sort(), ALL, command);
    });
  }

  it("is no change, and no difference to the gateway", async () => {
    const [a, b] = [await load(whole), await load(split)];
    for (const [before, after] of [[a, b], [b, a]] as const) {
      assert.deepEqual(diffApis(before, after, openapiPack).changes.map((c) => `${c.kind} ${c.subject}`), []);
      const { shared, withoutBackend, notPublished, differences } = compareWithGateway(before, after);
      assert.deepEqual([shared, withoutBackend, notPublished, differences], [4, [], [], []]);
    }
  });

  it("says in the list of access what it leaves out", async () => {
    assert.match(openapiPack.access!(await load(split), VERSION).problems.join("\n"), /\/p has a \$ref and operations next to it, which aren't listed: .*POST/);
    assert.deepEqual(openapiPack.access!(await load(whole), VERSION).problems, []);
  });

  it("is known for each file that reads the paths", () => {
    const src = fileURLToPath(new URL("../src/", import.meta.url));
    const reading = readdirSync(src, { recursive: true, encoding: "utf8" })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f.endsWith(".ts") && readFileSync(`${src}${f}`, "utf8").includes('"paths"'));
    // A new one? See that it takes the operations next to a $ref and behind it (path-item.ts), and add its command above
    assert.deepEqual(reading.sort(), [
      "access.ts",
      "agents/api.ts",
      "attributes.ts",
      "compare.ts",
      "diff/catalog.ts",
      "diff/swagger.ts",
      "docs/index.ts",
      "kong/api.ts",
      "kong/index.ts",
      "mock/index.ts",
      "mock/place.ts",
      "mock/traffic.ts",
      "recommended/required.ts",
      "recommended/structure.ts",
      "references.ts",
      "rules/required-fields.ts",
      "rules/util.ts",
      "tools.ts",
      "upgrade/v30.ts",
    ]);
  });
});
