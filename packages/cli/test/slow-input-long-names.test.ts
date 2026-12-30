import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { check, diffApis, fixAll, MemoryHost, type Document, type Issue } from "@apiward/engine";
import { openapiPack } from "@apiward/format-openapi";
import { applyBaseline, type BaselineEntry } from "../../engine/src/project/suppress.ts";
import { numbering } from "../../engine/src/secrets/scan.ts";
import { formatDiffText } from "../src/diff.ts";
import { cpuTime, within } from "./slow-input.ts";

/** A map compares all long texts of the same length with each other, unless `LongKeys` makes short ones of them. */
describe("text made to be slow: many places below one very long name", () => {
  const LONG = "N".repeat(100_000);
  const COUNT = 1500;
  const each = <T>(make: (n: number) => T): T[] => Array.from({ length: COUNT }, (_, i) => make(1000 + i));
  const uri = "mem:///a.json";
  const api = (paths: object, schemas: object = {}) => new MemoryHost({ [uri]: JSON.stringify({ openapi: "3.1.0", info: { title: "A", version: "1" }, paths, components: { schemas } }) });

  it("a baseline with rules that have another name now", () => {
    const issues = each((n) => ({ ruleId: "new", api: "a", message: "m", fingerprint: `i${n}`, location: { pointer: `/${LONG}/${n}` } }) as unknown as Issue);
    const entries = each((n): BaselineEntry => ({ rule: "old", pointer: `/${LONG}/${n}`, fingerprint: `e${n}`, message: "m" }));
    const start = cpuTime();
    const { fixed } = applyBaseline(issues, { api: "a", entries }, (rule) => (rule === "old" ? "new" : rule));
    within(cpuTime() - start, 7000);
    assert.equal(fixed.length, 0);
  });

  it("numbers of findings that are the same", () => {
    const numberOf = numbering();
    const doc = { uri } as Document;
    const start = cpuTime();
    const numbers = each((n) => numberOf(doc, [LONG, n], "key"));
    within(cpuTime() - start, 5000);
    assert.deepEqual([new Set(numbers).size, numberOf(doc, [LONG, 1000], "key")], [1, 2]);
  });

  it("changes as text, with the same message and with others", async () => {
    const paths = (type: string) => {
      const content = Object.fromEntries(each((n) => [`application/x${n}`, { schema: { type: "object", properties: { p: { type } } } }]));
      const parameters = each((n) => ({ name: `q${n}`, in: "query", schema: { type } }));
      return { [`/${LONG}`]: { post: { parameters, responses: { "200": { description: "OK", content } } } } };
    };
    const [before, after] = [await openapiPack.assemble(uri, api(paths("string"))), await openapiPack.assemble(uri, api(paths("integer")))];
    const result = diffApis(before, after, openapiPack);
    const start = cpuTime();
    const text = formatDiffText([{ api: "a", result }], { showSafe: false });
    within(cpuTime() - start, 9000);
    assert.match(text, new RegExp(`×${COUNT} media types`));
  });

  it("fixes", async () => {
    const properties = Object.fromEntries(each((n) => [`p${n}`, { type: "strng" }]));
    const disk = api({}, { [LONG]: { type: "object", properties } });
    const found = await check([{ id: "a", entry: uri }], { host: disk, packs: [openapiPack] });
    let round = 0;
    const start = cpuTime();
    const run = await fixAll(disk, async () => (round++ === 0 ? found : { ...found, issues: [] }), () => true, (fixes) => fixes[0]);
    within(cpuTime() - start, 9000);
    assert.ok(run.fixed.length >= COUNT, String(run.fixed.length));
  });
});
