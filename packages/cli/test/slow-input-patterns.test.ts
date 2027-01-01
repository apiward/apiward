import { graphqlPack } from "@apiward/format-graphql";
import { check, MemoryHost } from "@apiward/engine";
import { describe, it } from "node:test";
import { refusalOf } from "../../docs/src/refusal.ts";
import { translatePath, Unsupported } from "../../format-openapi/src/spectral/jsonpath.ts";
import { DEFINITION } from "../src/serve/operations.ts";
import { cpuTime, quick, within } from "./slow-input.ts";

const MB = 1_000_000;

/** Where a pattern could begin at each of the same characters, and read all the others each time. */
describe("text made to be slow: very many of the same characters", () => {
  it("a file that could be GraphQL", () => {
    for (const end of ["\n", "\r", "\u2028", " "]) quick(JSON.stringify(end), () => DEFINITION.test(`${end.repeat(MB)}x`));
  });

  it("the address of an API", () => {
    quick("slashes", () => refusalOf(`https://a.example${"/".repeat(MB)}x`, { target: "/a", missing: undefined }));
  });

  it("a JSONPath in a ruleset", () => {
    const translate = (path: string) => {
      try {
        return translatePath(path);
      } catch (err) {
        if (!(err instanceof Unsupported)) throw err;
      }
    };
    quick("spaces", () => translate(`$.paths[a${" ".repeat(MB)}'x']`));
  });

  it("names in GraphQL", async () => {
    const text = `type Query {\n  "At most 20 of them"\n  ${"e".repeat(MB)}x: [Int]\n}\n`;
    const start = cpuTime();
    await check([{ id: "a", files: ["mem:///a.graphql"] }], { host: new MemoryHost({ "mem:///a.graphql": text }), packs: [graphqlPack], recommended: true });
    within(cpuTime() - start, 5000, "a name with many of the same letters");
  });
});
