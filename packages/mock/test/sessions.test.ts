import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Sessions } from "../src/index.ts";

describe("sessions of a mock", () => {
  it("are apart, also for each API", () => {
    const s = new Sessions(() => {});
    s.of("a", "one").set("k", "1");
    assert.deepEqual([s.of("a", "one").get("k"), s.of("b", "one").get("k"), s.of("a", "two").get("k")], ["1", undefined, undefined]);
    assert.deepEqual([s.of("a", "one").next("p"), s.of("a", "one").next("p"), s.of("b", "one").next("p")], [0, 1, 0]);
    // Looking makes none
    assert.deepEqual(s.list(), [{ name: "one", resources: 1 }]);
    s.of("a", "three").set("k", "3");
    s.reset("one");
    s.reset("none");
    assert.deepEqual([s.of("a", "one").next("p"), s.list().map((x) => x.name)], [0, ["one", "three"]]);
    s.reset();
    assert.deepEqual(s.list(), []);
  });

  it("have limits, and the one that wasn't used for the longest time goes first", () => {
    const log: string[] = [];
    const s = new Sessions((l) => log.push(l), { sessions: 2, resources: 2, each: 100, all: 150 });
    const [a, b, c] = ["a", "b", "c"].map((name) => s.of("api", name));
    for (const k of ["1", "2"]) assert.equal(a!.set(k, "x"), true);
    assert.equal(a!.set("3", "x"), false);
    assert.equal(a!.set("1", "y"), true, "one that is there can change");
    a!.delete("2");
    assert.equal(a!.set("3", "x"), true);
    assert.equal(a!.set("3", "x".repeat(100)), false);
    b!.set("1", "x");
    a!.get("1");
    c!.set("1", "x");
    assert.deepEqual(s.list().map((x) => x.name), ["a", "c"]);
    assert.match(log.join(), /forgot the one that wasn't used for the longest time: b$/);
    // All together
    a!.set("1", "x".repeat(70));
    assert.equal(c!.set("1", "x".repeat(80)), true);
    assert.deepEqual(s.list().map((x) => x.name), ["c"]);
  });

  it("lists what starts alike in the order it was made, for one API and session", () => {
    const all = new Sessions(() => undefined);
    const [a, b, other] = [all.of("a", "s"), all.of("b", "s"), all.of("a", "t")];
    for (const key of ["x/1", "y/1", "x/2"]) a.set(key, `"${key}"`);
    b.set("x/3", "3");
    a.set("x/1", "1");
    assert.deepEqual([a.list("x/"), b.list("x/"), other.list("x/")], [["1", '"x/2"'], ["3"], []]);
  });

  it("forget the oldest answers first, and never a resource for them", () => {
    const all = new Sessions(() => undefined, { resources: 2, each: 100 });
    const s = all.of("a", "s");
    s.set("k", "x".repeat(40));
    for (const key of ["1", "2", "3"]) s.remember(key, "y".repeat(10));
    assert.deepEqual(["1", "2", "3"].map((key) => s.answered(key)?.length), [undefined, 10, 10]);
    assert.deepEqual(all.list(), [{ name: "s", resources: 1 }]);
    assert.equal(s.set("l", "x".repeat(40)), true);
    assert.deepEqual([s.answered("2"), s.answered("3")?.length], [undefined, 10]);
    s.remember("4", "y".repeat(90));
    assert.deepEqual([s.answered("4"), s.get("k")?.length, all.of("b", "s").answered("3")], [undefined, 40, undefined]);
  });

  it("forget no answer for what doesn't fit anyway, and answers before other sessions", () => {
    const all = new Sessions(() => undefined, { resources: 2, each: 100, all: 150 });
    const [a, b] = [all.of("a", "s"), all.of("a", "t")];
    a.set("k", "x".repeat(60));
    a.remember("1", "first");
    a.remember("1", "again");
    assert.equal(a.set("l", "x".repeat(90)), false);
    a.remember("2", "y".repeat(90));
    assert.equal(a.answered("1"), "again");
    b.set("k", "x".repeat(60));
    b.remember("1", "y".repeat(30));
    assert.deepEqual([a.get("k")?.length, b.get("k")?.length, a.answered("1")], [60, 60, undefined]);
  });
});
