import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { folder, runIn } from "./folder.ts";

const { dir, write } = folder();
const run = (...args: string[]) => runIn(dir, args).out;
const json = (schema: unknown, more: object = {}) => ({ description: "x", content: { "application/json": { schema, ...more } } });
const api = (get: object, components: object = {}, version = "3.0.3") => ({ openapi: version, info: { title: "T", version: "1" }, paths: { "/a": { get: { responses: { 200: { description: "OK" } }, ...get } } }, components });
const save = (name: string, value: object) => write(name, JSON.stringify(value));
const findings = (out: string) => out.split("\n").filter((line) => /^ +(✖|⚠) /.test(line)).map((line) => line.trim().split(/ {2,}/).slice(0, 2).join(" "));

describe("messages that say what is the matter (#426)", () => {
  const error = (key: string) => ({ type: "object", required: [key], properties: { [key]: { type: "integer" } } });

  it("names the answers that share a change, and counts media types", () => {
    const answers = (key: string) => api({ responses: { 200: { description: "OK" }, 404: json(error(key)), 409: json(error(key)) } });
    save("a.json", answers("code"));
    save("b.json", answers("number"));
    assert.match(run("diff", "a.json", "b.json"), /"code" of GET \/a was removed \(in the answers 404, 409\)/);
    const types = (key: string) => api({ responses: { 200: { description: "x", content: { "application/json": { schema: error(key) }, "application/x.y+json": { schema: error(key) } } } } });
    save("a.json", types("code"));
    save("b.json", types("number"));
    assert.match(run("diff", "a.json", "b.json"), /"code" of GET \/a was removed \(×2 media types\)/);
  });

  it("says once that a type changed, and nothing about what is in the new one", () => {
    const query = (schema: object) => api({ parameters: [{ name: "v", in: "query", schema }] });
    const text = { type: "string", enum: ["a", "b"] };
    const list = { type: "array", items: text };
    const object = { type: "object", required: ["a"], properties: { a: text } };
    for (const [was, is] of [[text, list], [list, { type: "string" }], [{ type: "string" }, object], [object, { type: "string" }], [object, list]] as const) {
      save("a.json", query(was));
      save("b.json", query(is));
      const out = run("diff", "a.json", "b.json");
      assert.deepEqual(findings(out).length, 1, out);
      assert.match(out, new RegExp(`changed type from ${was.type} to ${is.type}`));
      assert.match(out, /Add a property or parameter with a new name/);
    }
    // Fewer types are safe in an answer, but losing the properties isn't
    const lost = (schema: object) => api({ responses: { 200: json(schema) } });
    for (const type of [{}, { type: ["object", "string"] }]) {
      save("a.json", { ...lost({ ...object, type: undefined, ...type }), openapi: "3.1.0" });
      save("b.json", { ...lost({ type: "string" }), openapi: "3.1.0" });
      assert.match(run("diff", "a.json", "b.json"), /breaking Response property "a" of GET \/a was removed/);
    }
    // The same type on both sides, or none
    for (const type of [{ type: "array" }, {}, { type: "string" }]) {
      save("a.json", query({ ...type, items: { type: "string" } }));
      save("b.json", query({ ...type, items: { type: "integer" } }));
      assert.match(run("diff", "a.json", "b.json"), /changed type from string to integer/);
    }
  });

  it("reports an empty type once, and no example because of it", () => {
    for (const nullable of [{}, { nullable: true }]) {
      save("a.json", api({}, { schemas: { S: { type: null, example: "abc", ...nullable } } }));
      const found = run("check", "a.json", "--no-recommended").split("\n").filter((line) => /:\d+  (error|warn) /.test(line));
      assert.equal(found.length, 1, found.join("\n"));
      assert.match(found[0]!, /must be one of: "array"/);
    }
  });

  it("says that an example can't have a $ref, and what can", () => {
    const schema = { type: "object", additionalProperties: false, properties: { a: { type: "string" } } };
    const example = { $ref: "#/components/examples/X" };
    save("a.json", api({ responses: { 200: json(schema, { example }) } }, { examples: { X: { value: { a: "b" } } } }));
    assert.match(run("check", "a.json", "--no-recommended"), /\(a \$ref isn't followed in an example: write the value here, or use "examples", which can have a \$ref\)/);
    save("a.json", api({}, { schemas: { S: { ...schema, example } } }));
    assert.match(run("check", "a.json", "--no-recommended"), /\(a \$ref isn't followed in an example: write the value here\)/);
    save("a.json", api({ responses: { 200: json(schema, { example: { b: 1 } }) } }));
    assert.doesNotMatch(run("check", "a.json", "--no-recommended"), /isn't followed/);
  });
});
