/** The homepage and the manual on the website. The manual has everything that `--help` says, and its links lead somewhere. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { COMMANDS } from "../../packages/cli/src/help.ts";
import { manualPages } from "../manual.ts";

const pages = manualPages("../v-1/manual.css", "1.2.3");
const written = (s: string) => s.replace(/\n/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

describe("the homepage", () => {
  it("links to guides that exist, and passes on links to the playground, which was there before", () => {
    const html = readFileSync(new URL("../../packages/web/home.html", import.meta.url), "utf8");
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1] as string);
    for (const needed of ["playground/", "manual/", "https://github.com/apiward/apiward-demo/pull/1"]) assert.ok(hrefs.includes(needed), needed);
    for (const href of hrefs) {
      const guide = /\/blob\/main\/(.+)$/.exec(href)?.[1];
      if (guide !== undefined) assert.ok(existsSync(fileURLToPath(new URL(`../../${guide}`, import.meta.url))), href);
    }
    const forward = readFileSync(new URL("../../packages/web/forward.js", import.meta.url), "utf8");
    const from = (search: string, hash = "", pasted?: string) => {
      let to: string | undefined;
      const location = { search, hash, replace: (x: string) => (to = x) };
      runInNewContext(forward, { location, addEventListener: (type: string, listener: () => void) => {
        assert.equal(type, "hashchange");
        if (pasted === undefined) return;
        location.hash = pasted;
        listener();
      } });
      return to;
    };
    assert.equal(from("", "#s=abc_-"), "playground/#s=abc_-");
    assert.equal(from("?sample=changes"), "playground/?sample=changes");
    assert.equal(from("?old=https://a.example/1&url=https://a.example/2"), "playground/?old=https://a.example/1&url=https://a.example/2");
    assert.equal(from("?sample=orders&view=docs&op=POST+/orders"), "playground/?sample=orders&view=docs&op=POST+/orders");
    assert.equal(from(""), undefined);
    assert.equal(from("?utm_source=x", "#content"), undefined);
    assert.equal(from("", "", "#s=abc"), "playground/#s=abc", "pasted into a tab with the homepage");
  });
});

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
        else if (!href.startsWith("https://") && !["../", "../playground/"].includes(href)) assert.ok(pages.has(href), `${file}: ${href}`);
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
