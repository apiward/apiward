/** The manual on the website has everything that `--help` says, and its links lead somewhere. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "../../packages/cli/src/help.ts";
import { manualPages } from "../manual.ts";

const pages = manualPages("../v-1/manual.css", "1.2.3");
const written = (s: string) => s.replace(/\n/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

describe("the manual", () => {
  it("has a page for each command, with all that its help says", () => {
    assert.equal(pages.size, Object.keys(COMMANDS).length + 1);
    for (const [name, help] of Object.entries(COMMANDS)) {
      const page = pages.get(`${name.replace(" ", "-")}.html`) ?? assert.fail(`no page for ${name}`);
      const main = page.slice(page.indexOf("<main"));
      for (const part of [`apiward ${name}`, help.short, help.about ?? "", help.takes ?? "", ...(help.options ?? []).flat(), ...help.examples.flat(), ...help.exit.split(" · ").map((e) => e.replace(/^\d+/, "").trim())]) {
        assert.ok(main.includes(written(part)), `${name}: ${part}`);
      }
    }
  });

  it("links only to pages, places and guides that exist", () => {
    for (const [file, html] of pages) {
      const ids = [...html.matchAll(/ id="([^"]*)"/g)].map((m) => m[1] as string);
      assert.equal(new Set(ids).size, ids.length, `${file}: an id is there twice: ${ids.join(" ")}`);
      for (const [, href = ""] of html.matchAll(/<a [^>]*href="([^"]*)"/g)) {
        const guide = /\/blob\/main\/(.+)$/.exec(href)?.[1];
        if (guide !== undefined) assert.ok(existsSync(fileURLToPath(new URL(`../../${guide}`, import.meta.url))), `${file}: ${href}`);
        else if (href.startsWith("#")) assert.ok(ids.includes(href.slice(1)), `${file}: ${href}`);
        else if (!href.startsWith("https://") && href !== "../") assert.ok(pages.has(href), `${file}: ${href}`);
      }
    }
  });

  it("marks the page that is open, and shows placeholders as text", () => {
    assert.match(pages.get("attest-verify.html") ?? "", /<a href="attest-verify\.html" aria-current="page">/);
    assert.match(pages.get("check.html") ?? "", /<dt id="base"><a href="#base"><code>--base &lt;git-ref&gt;<\/code>/);
    assert.match(pages.get("check.html") ?? "", /<dt id="watch">/);
    assert.match(pages.get("check.html") ?? "", /The last release is 1\.2\.3, and something new here can come with the next one/);
    assert.match(pages.get("serve.html") ?? "", /<h2>Environment variables<\/h2>\n<dl>\n<dt id="apiward-token">/);
  });
});
