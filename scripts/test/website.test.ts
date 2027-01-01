/** The homepage, the manual and the guides on the website. The manual has everything that `--help` says, the guides are those of docs/, and all links lead somewhere. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { guide } from "@apiward/engine";
import { COMMANDS, helpFor } from "../../packages/cli/src/help.ts";
import { builtInRules, otherExplanations } from "../../packages/cli/src/runner.ts";
import { esc, forwardTo, MOVED } from "../page.ts";
import { diagram } from "../diagrams.ts";
import { exampleNames, examplesOf, fileOfExample, filesOf } from "../examples.ts";
import { guidePages, sourceOf } from "../guides.ts";
import { manualPages } from "../manual.ts";
import { program } from "../../packages/cli/src/programs.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const pages = manualPages("../v-1/manual.css", "1.2.3");
const guides = guidePages("../v-1/", "1.2.3");
const web = (name: string) => readFileSync(new URL(`../../packages/web/${name}`, import.meta.url), "utf8");
/** By address: the pages with their HTML. */
const site = new Map([["", web("home.html")], ["playground/", web("index.html")], ...[["manual", pages] as const, ["guides", guides] as const].flatMap(([folder, all]) => [...all].map(([file, html]): [string, string] => [`${folder}/${file === "index.html" ? "" : file}`, html]))]);
const idsOf = (html: string) => [...html.matchAll(/ id="([^"]*)"/g)].map((m) => m[1] as string);
const written = (s: string) => s.replace(/\n/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

describe("the homepage", () => {
  it("links to guides that exist, and passes on links to the playground, which was there before", () => {
    const html = readFileSync(new URL("../../packages/web/home.html", import.meta.url), "utf8");
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1] as string);
    for (const needed of ["playground/", "manual/", "https://github.com/apiward/apiward-demo/pull/1"]) assert.ok(hrefs.includes(needed), needed);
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

it("each link of the website leads to a page, a place or a file that exists", () => {
  const HOME = "https://apiward.github.io/apiward/";
  const FILE = /^https:\/\/github\.com\/apiward\/apiward\/(?:blob|tree)\/main\/([^#]+)/;
  const wrong: string[] = [];
  for (const [address, html] of site) {
    const ids = idsOf(html);
    assert.equal(new Set(ids).size, ids.length, `${address}: an id is there twice: ${ids.join(" ")}`);
    for (const [, href = ""] of html.matchAll(/<a [^>]*href="([^"]*)"/g)) {
      const to = new URL(href.replaceAll("&amp;", "&"), HOME + address);
      const file = FILE.exec(to.href)?.[1];
      if (file !== undefined) {
        const guide = /^docs\/([\w-]+)\.md$/.exec(file)?.[1];
        const isSource = address === `guides/${guide === "README" ? "" : `${guide}.html`}`;
        if (!existsSync(fileURLToPath(new URL(`../../${file}`, import.meta.url))) || (guides.has(`${guide}.html`) && !isSource)) wrong.push(`${address}: ${href}`);
      } else if (to.href.startsWith(HOME)) {
        const page = site.get(to.pathname.slice("/apiward/".length).replace(/index\.html$/, ""));
        if (page === undefined || (to.hash !== "" && !to.pathname.endsWith("/playground/") && !idsOf(page).includes(decodeURIComponent(to.hash.slice(1))))) wrong.push(`${address}: ${href}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

it("pages that have moved lead to one that exists, and hide none", () => {
  for (const [old, now] of MOVED) {
    for (const all of [pages, guides]) assert.deepEqual([all.has(old), all.has(now)], [false, true], old);
    assert.ok(forwardTo(now).includes(`content="0; url=${now}"`));
  }
});

it("each command says what it does, has two examples with options that it has, and each option is in a guide", () => {
  const text = [...guides.values()].join("\n");
  for (const [name, { about, examples, options = [] }] of Object.entries(COMMANDS)) {
    assert.ok((about ?? "").length > 80, `${name}: say in "about" what it does, and when to use it`);
    assert.ok(examples.length >= 2, `${name}: two examples`);
    const flags = options.flatMap(([flag]) => flag.match(/--[\w-]+|^[A-Z_]+$/g) ?? []);
    for (const [command] of examples) for (const flag of command.replace(/^claude .* -- /, "").match(/--[\w-]+/g) ?? []) assert.ok(flags.includes(flag), `${name} has no ${flag}`);
    for (const flag of flags) assert.match(text, new RegExp(`${flag}(?![\\w-])`), `${name}: no guide has ${flag}`);
  }
});

it("each address that the tool shows leads to a page and a place in it", () => {
  const shown = [
    ...[...builtInRules().values()].flatMap((meta) => [meta, ...otherExplanations(meta)]).map((m) => [m.id, m.docs]),
    ...Object.keys(COMMANDS).map((name) => [`${name} --help`, /^Guide: (.*)$/m.exec(helpFor(name))?.[1] ?? ""]),
  ] as [string, string][];
  // Those in messages, and in files that aren't made from code
  for (const file of execFileSync(program("git"), ["ls-files", "packages", "action", "gitlab", "docs", "README.md"], { cwd: ROOT, encoding: "utf8" }).split("\n")) {
    if (!/\.(?:ts|md|json|yml)$/.test(file) || /\/(?:test|samples)\//.test(file) || !existsSync(join(ROOT, file))) continue;
    const text = readFileSync(join(ROOT, file), "utf8");
    if (/^packages\/.*\/src\/.*\.ts$/.test(file)) assert.doesNotMatch(text, /github\.com\/apiward\/apiward\/blob\//, `${file}: use guide() of the engine`);
    for (const [address] of text.matchAll(/https:\/\/apiward\.github\.io\/apiward\/guides\/[\w.#-]*/g)) shown.push([file, address.replace(/\.$/, "")]);
    if (file.endsWith(".ts")) for (const [, name = "", place] of text.matchAll(/\bguide\("([\w-]+)"(?:, "([\w-]+)")?\)/g)) shown.push([file, guide(name, place)]);
  }
  assert.ok(shown.length > 200, String(shown.length));
  const wrong = shown.filter(([, address]) => {
    const start = "https://apiward.github.io/apiward/guides/";
    if (!address.startsWith(start)) return address.includes("apiward/apiward");
    const [file = "", place] = address.slice(start.length).split("#");
    const html = guides.get(file === "" ? "index.html" : file);
    return html === undefined || (place !== undefined && !idsOf(html).includes(place));
  });
  assert.deepEqual(wrong, []);
});

describe("the guides", () => {
  it("have a page for each one that the index links to, and none for the design", () => {
    const index = readFileSync(new URL("../../docs/README.md", import.meta.url), "utf8").split("## How Apiward is designed");
    const linked = (text = "") => [...text.matchAll(/\]\(([\w-]+)\.md\)/g)].map((m) => `${m[1]}.html`);
    assert.ok(linked(index[1]).length > 0);
    assert.deepEqual([...guides.keys()].sort(), ["index.html", ...linked(index[0]), ...exampleNames().map(fileOfExample)].sort());
    for (const [file, html] of guides) assert.ok(html.includes(`<a href="${file.startsWith("example-") ? "examples.html" : file}" aria-current="page">`), file);
    const about = (file: string) => /<meta name="description" content="([^"]*)">/.exec(guides.get(file) ?? "")?.[1];
    assert.match(about("index.html") ?? "", /^Apiward checks API descriptions/);
    assert.match(about("flows.html") ?? "", /^Which part of Apiward to use, and when/);
    for (const file of guides.keys()) assert.ok(about(file), file);
  });

  it("have names in the menu that fit on one line", () => {
    const menu = /<nav aria-label="Guides">([^]*?)<\/nav>/.exec(guides.get("index.html") ?? "")?.[1] ?? "";
    const names = [...menu.matchAll(/<(?:a|h2)[^>]*>([^<]*)</g)].map((m) => m[1] as string);
    assert.ok(names.length > 25, String(names.length));
    assert.deepEqual(names.filter((name) => name.length > 20), [], "use a shorter name in docs/README.md, and say the rest behind it");
  });

  it("show all that the Markdown has", () => {
    for (const [file, html] of guides) {
      const text = readFileSync(new URL(`../../${sourceOf(file === "index.html" ? "README" : file.replace(".html", ""))}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
      const code = [...text.matchAll(/^```(\w*)\n([\s\S]*?)\n```$/gm)];
      for (const [, language, block = ""] of code) if (language !== "mermaid") assert.ok(html.includes(`<pre><code>${esc(block)}</code></pre>`), `${file}: ${block}`);
      assert.equal(html.split('<svg viewBox="').length - 1, code.filter(([, language]) => language === "mermaid").length, file);
      const rest = text.replace(/^```[\s\S]*?\n```$/gm, "");
      // Without the lines below the heads, and heads without a text
      const rows = rest.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("|") && !/^[ |:-]+$/.test(line));
      assert.equal(html.split("<tr>").length - 1, rows.length, `${file}: rows of tables`);
      // What our Markdown doesn't know would be shown as text
      const shown = html.replace(/<(pre|code)>[^]*?<\/\1>/g, "");
      assert.doesNotMatch(shown, /&lt;(?:[!/a-z]|<a )|\]\(|\*\*|```/, file);
    }
    assert.match(guides.get("mock.html") ?? "", /<details><summary>All codes<\/summary>\n<div class="table">[^]*<\/table><\/div>\n<\/details>/);
    assert.match(guides.get("editors.html") ?? "", /<kbd>⌘\.<\/kbd>/);
    assert.match(guides.get("embed.html") ?? "", /<source media="\(prefers-color-scheme: dark\)" srcset="\.\.\/v-1\/docs-dark\.png"><img src="\.\.\/v-1\/docs-light\.png" alt="The documentation/);
  });

  it("show the files of an example, and the manual leads to it from each of its commands", () => {
    for (const name of exampleNames()) {
      const html = guides.get(fileOfExample(name)) ?? "";
      assert.ok(filesOf(name).length > 0, name);
      for (const file of filesOf(name)) assert.ok(html.includes(`<h3>${file}</h3>\n<pre><code>${esc(readFileSync(join(ROOT, "examples", name, file), "utf8").replace(/\r\n/g, "\n"))}</code></pre>`), `${name}: ${file}`);
    }
    assert.deepEqual([...examplesOf("rules test").keys()], ["own-rule"]);
    for (const command of Object.keys(COMMANDS)) for (const name of examplesOf(command).keys()) assert.ok(pages.get(`${command.replace(/ /g, "-")}.html`)?.includes(`href="../guides/${fileOfExample(name)}"`), `${command}: ${name}`);
  });

  it("have diagrams with a text for screen readers, and none that can't be drawn", () => {
    const flow = diagram('flowchart LR\n  a["One<br/>two"] --> b{"Is <it>?"}\n  b -- no --> c["End"]\n  b -. "or" .-> d["Else"]\n  d -.-> b');
    assert.match(flow, /aria-label="One two → Is &lt;it&gt;\?; Is &lt;it&gt;\? → \(no\) End; Is &lt;it&gt;\? ↔ \(or\) Else"/);
    assert.equal(flow.split('class="box"').length - 1, 4);
    assert.equal(flow.split('class="point"').length - 1, 4, "one more for the way back");
    assert.match(diagram("sequenceDiagram\n  participant A as Ann\n  participant B as Bob\n  A->>B: hello\n  Note over A,B: a note\n  B-->>A: hi\n  A->>A: think"), /aria-label="Ann → Bob: hello; a note; Bob → Ann: hi; Ann → Ann: think"/);
    for (const [wrong, why] of [
      ["pie\n  x", /can't be drawn: pie/],
      ["flowchart LR\n  a[One]", /before it says what it is: a\[One\]/],
      ['flowchart LR\n  a["A"] ==> b["B"]', /can't be drawn/],
      ['flowchart LR\n  a["A"] --> b', /before it says what it is/],
      ['flowchart LR\n  a["A"] --> b["B"]\n  b --> c["C"]\n  c --> a', /circle/],
      ['flowchart LR\n  a["A"] --> b["B"]\n  b --> c["C"]\n  a --> c', /over other steps/],
      ["sequenceDiagram\n  loop x", /can't be drawn: loop x/],
      ["sequenceDiagram\n  participant A as Ann\n  A->>B: hello", /B, which isn't a participant/],
    ] as const) assert.throws(() => diagram(wrong), why);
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

  it("marks the page that is open, and shows placeholders as text", () => {
    assert.match(pages.get("attest-verify.html") ?? "", /<a href="attest-verify\.html" aria-current="page">/);
    assert.match(pages.get("check.html") ?? "", /<dt id="base"><a href="#base"><code>--base &lt;git-ref&gt;<\/code>/);
    assert.match(pages.get("check.html") ?? "", /<dt id="watch">/);
    assert.match(pages.get("check.html") ?? "", /The last release is 1\.2\.3, and something new here can come with the next one/);
    assert.match(pages.get("serve.html") ?? "", /<h2>Environment variables<\/h2>\n<dl>\n<dt id="apiward-token">/);
  });
});
