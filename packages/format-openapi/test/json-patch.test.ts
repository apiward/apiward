import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jsonPatch } from "../src/mock/json-patch.ts";

const after = (value: unknown, ...patch: unknown[]) => {
  const was = JSON.stringify(value);
  const out = jsonPatch(value, patch);
  assert.equal(JSON.stringify(value), was, "what was given stays as it is");
  return "wrong" in out ? `${out.wrong}: ${out.reason}` : out.value;
};

describe("JSON Patch", () => {
  it("does what the examples of RFC 6902 say", () => {
    const cases: [unknown, unknown[], unknown][] = [
      [{ foo: "bar" }, [{ op: "add", path: "/baz", value: "qux" }], { baz: "qux", foo: "bar" }],
      [{ foo: ["bar", "baz"] }, [{ op: "add", path: "/foo/1", value: "qux" }], { foo: ["bar", "qux", "baz"] }],
      [{ baz: "qux", foo: "bar" }, [{ op: "remove", path: "/baz" }], { foo: "bar" }],
      [{ foo: ["bar", "qux", "baz"] }, [{ op: "remove", path: "/foo/1" }], { foo: ["bar", "baz"] }],
      [{ baz: "qux", foo: "bar" }, [{ op: "replace", path: "/baz", value: "boo" }], { baz: "boo", foo: "bar" }],
      [{ foo: { bar: "baz", waldo: "fred" }, qux: { corge: "grault" } }, [{ op: "move", from: "/foo/waldo", path: "/qux/thud" }], { foo: { bar: "baz" }, qux: { corge: "grault", thud: "fred" } }],
      [{ foo: ["all", "grass", "cows", "eat"] }, [{ op: "move", from: "/foo/1", path: "/foo/3" }], { foo: ["all", "cows", "eat", "grass"] }],
      [{ baz: "qux", foo: ["a", 2, "c"] }, [{ op: "test", path: "/baz", value: "qux" }, { op: "test", path: "/foo/1", value: 2 }], { baz: "qux", foo: ["a", 2, "c"] }],
      [{ foo: "bar" }, [{ op: "add", path: "/child", value: { grandchild: {} } }], { foo: "bar", child: { grandchild: {} } }],
      [{ foo: "bar" }, [{ op: "add", path: "/baz", value: "qux", xyz: 123 }], { foo: "bar", baz: "qux" }],
      [{ "/": 9, "~1": 10 }, [{ op: "test", path: "/~01", value: 10 }], { "/": 9, "~1": 10 }],
      [{ foo: ["bar"] }, [{ op: "add", path: "/foo/-", value: ["abc", "def"] }], { foo: ["bar", ["abc", "def"]] }],
    ];
    for (const [value, patch, expected] of cases) assert.deepEqual(after(value, ...patch), expected);
  });

  it("does more that is allowed", () => {
    assert.deepEqual(after({ a: 1 }, { op: "add", path: "/a", value: 2 }), { a: 2 });
    assert.deepEqual(after({ a: 1 }, { op: "replace", path: "", value: { b: 1 } }), { b: 1 });
    assert.deepEqual(after({ a: { b: 1 } }, { op: "move", from: "/a", path: "" }), { b: 1 });
    assert.deepEqual(after({ a: { x: 1, y: [2] } }, { op: "test", path: "/a", value: { y: [2], x: 1 } }), { a: { x: 1, y: [2] } });
    // A copy is one of its own, and so is a value
    assert.deepEqual(after({ a: { b: 1 } }, { op: "copy", from: "/a", path: "/c" }, { op: "replace", path: "/c/b", value: 2 }), { a: { b: 1 }, c: { b: 2 } });
    assert.deepEqual(after({ a: 1 }, { op: "move", from: "/a", path: "/a" }), { a: 1 });
    const odd = after({}, { op: "add", path: "/__proto__", value: { x: 1 } }) as object;
    assert.deepEqual([Object.keys(odd), Object.getPrototypeOf(odd)], [["__proto__"], Object.prototype]);
  });

  it("does nothing at all if one operation can't be done, and says which", () => {
    const value = { a: 1, list: [1, 2] };
    assert.equal(after(value, { op: "add", path: "/b", value: 1 }, { op: "remove", path: "/c" }), 'state: operation 2: there is nothing at "/c"');
    const state: unknown[] = [
      { op: "test", path: "/a", value: "1" }, { op: "test", path: "/list", value: [1] }, { op: "replace", path: "/b", value: 1 }, { op: "add", path: "/b/c", value: 1 }, { op: "add", path: "/a/c", value: 1 },
      { op: "add", path: "/list/3", value: 1 }, { op: "add", path: "/list/01", value: 1 }, { op: "remove", path: "/list/-" }, { op: "remove", path: "/list/length" }, { op: "copy", from: "/toString", path: "/b" }, { op: "remove", path: "" },
    ];
    for (const o of state) assert.match(String(after(value, o)), /^state: /, JSON.stringify(o));
    const patch: unknown[] = [null, 1, {}, { op: "add", path: "/b" }, { op: "add", value: 1 }, { op: "add", path: "b", value: 1 }, { op: "Add", path: "/b", value: 1 }, { op: "copy", path: "/b" }, { op: "move", from: "/list", path: "/list/0" }];
    for (const o of patch) assert.match(String(after(value, o)), /^patch: operation 1: /, JSON.stringify(o));
  });

  it("has limits: a few copies would double the data each time", () => {
    const copies = Array.from({ length: 60 }, (_, i) => ({ op: "copy", from: "", path: `/c${i}` }));
    assert.match(String(after({ a: "text" }, ...copies)), /^patch: operation \d+: the mock copies at most 100000 characters$/);
    assert.match(String(after({}, ...Array.from({ length: 1001 }, () => ({ op: "test", path: "", value: {} })))), /^patch: the mock takes at most 1000 operations$/);
  });
});
