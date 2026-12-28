/**
 * The guides on the website, made from the Markdown files in docs/. docs/README.md
 * says which ones there are, in which groups and order: a guide that is linked
 * there has a page. build-web.ts writes them to build/site/guides/.
 */
import { readFileSync } from "node:fs";
import { type Block, type Inline, parseMarkdown } from "../packages/docs/src/markdown.ts";
import { diagram } from "./diagrams.ts";
import { entry, esc, page } from "./page.ts";

const DOCS = new URL("../docs/", import.meta.url);
/** Links start from here, so that those to files without a page lead to GitHub. */
const ONLINE = "https://github.com/apiward/apiward/blob/main/docs/";
/** From here on, the index is about how Apiward is made. */
const DESIGN = "How Apiward is designed";

const fileOf = (name: string) => (name === "README" ? "index.html" : `${name}.html`);
const textOf = (list: readonly Inline[]): string => list.map((n) => (typeof n === "string" ? n : "list" in n ? textOf(n.list) : n.kind === "break" ? " " : n.text)).join("");
/** The same as on GitHub, as people link to them. */
const anchorOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/ /g, "-");
const parse = (name: string, text: string) => parseMarkdown(text, `${ONLINE}${name}.md`);
const read = (name: string) => readFileSync(new URL(`${name}.md`, DOCS), "utf8").replace(/\r\n/g, "\n");
/** The guide that an address on GitHub is for, and the place in it. */
function guideAt(href: string): { readonly name: string; readonly hash: string } | undefined {
  if (!href.startsWith(ONLINE)) return undefined;
  const m = /^([\w-]+)\.md(#.*)?$/.exec(href.slice(ONLINE.length));
  return m === null ? undefined : { name: m[1] as string, hash: m[2] ?? "" };
}

type Group = { readonly title: string; readonly guides: readonly { readonly name: string; readonly label: string }[] };

/** The groups of the index with their guides. */
function groups(): Group[] {
  const out: { title: string; guides: { name: string; label: string }[] }[] = [];
  const links = (list: readonly Inline[]): void => {
    for (const n of list) {
      if (typeof n === "string" || !("list" in n)) continue;
      const guide = n.kind === "link" ? guideAt(n.href) : undefined;
      const label = textOf(n.list);
      if (guide !== undefined) out.at(-1)?.guides.push({ name: guide.name, label: `${label.charAt(0).toUpperCase()}${label.slice(1)}` });
      else links(n.list);
    }
  };
  for (const block of parse("README", read("README"))) {
    if (block.kind === "h" && textOf(block.list) === DESIGN) break;
    if (block.kind === "h" && block.level === 2) out.push({ title: textOf(block.list), guides: [] });
    if (block.kind === "list") for (const item of block.items) for (const b of item) if (b.kind === "p") links(b.list);
  }
  return out;
}

class Guide {
  private readonly name: string;
  private readonly known: ReadonlySet<string>;
  private readonly pictures: string;
  private readonly anchors = new Map<string, number>();
  title = "";
  /** The first paragraph, if there is one before the first part. */
  about: string | undefined;

  constructor(name: string, known: ReadonlySet<string>, pictures: string) {
    this.name = name;
    this.known = known;
    this.pictures = pictures;
  }

  /** What our Markdown doesn't have is taken out first: diagrams, pictures for light and dark, and comments. */
  html(): string {
    const out: string[] = [];
    let plain: string[] = [];
    const flush = () => {
      out.push(this.blocks(parse(this.name, plain.join("\n"))));
      plain = [];
    };
    const lines = read(this.name).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string;
      const until = (end: string) => {
        const from = i;
        while (i < lines.length && (i === from || lines[i] !== end)) i++;
        if (i === lines.length) throw new Error(`docs/${this.name}.md:${from + 1}: this has no end`);
        return lines.slice(from + 1, i);
      };
      if (line === "```mermaid") {
        flush();
        out.push(diagram(until("```").join("\n")));
      } else if (line === "<picture>") {
        flush();
        out.push(this.picture(until("</picture>").join("\n")));
      } else if (/^`{3,}/.test(line)) {
        const from = i;
        until((/^`+/.exec(line) as RegExpExecArray)[0]);
        plain.push(...lines.slice(from, i + 1));
      } else if (!(line.startsWith("<!--") && line.endsWith("-->"))) plain.push(line);
    }
    flush();
    return out.filter((s) => s !== "").join("\n");
  }

  private picture(source: string): string {
    const [dark, light] = [/srcset="images\/([\w.-]+)"/, /src="images\/([\w.-]+)"/].map((r) => r.exec(source)?.[1]);
    const alt = /alt="([^"]*)"/.exec(source)?.[1];
    if (dark === undefined || light === undefined || alt === undefined) throw new Error(`docs/${this.name}.md: a picture needs one for dark, one for light, and a text`);
    return `<picture><source media="(prefers-color-scheme: dark)" srcset="${this.pictures}${dark}"><img src="${this.pictures}${light}" alt="${alt}"></picture>`;
  }

  private address(href: string): string {
    const guide = guideAt(href);
    if (guide === undefined || !this.known.has(guide.name)) return href;
    return guide.name === this.name && guide.hash !== "" ? guide.hash : `${fileOf(guide.name)}${guide.hash}`;
  }

  private inline(list: readonly Inline[]): string {
    return list
      .map((n) => {
        if (typeof n === "string") return esc(n).replace(/&lt;(\/?)kbd&gt;/g, "<$1kbd>");
        if (n.kind === "code") return `<code>${esc(n.text)}</code>`;
        if (n.kind === "break") return "<br>";
        if (n.kind === "image") throw new Error(`docs/${this.name}.md: write a picture as <picture>, for light and dark`);
        if (n.kind === "link") return `<a href="${esc(this.address(n.href))}">${this.inline(n.list)}</a>`;
        return `<${n.kind}>${this.inline(n.list)}</${n.kind}>`;
      })
      .join("");
  }

  private blocks(blocks: readonly Block[]): string {
    return blocks.map((b) => this.block(b)).join("\n");
  }

  private block(b: Block): string {
    switch (b.kind) {
      case "p":
        // A part that can be opened. The text of the summary has no HTML of its own
        if (textOf(b.list) === "</details>") return "</details>";
        if (/^<details><summary>[^<>]+<\/summary>$/.test(textOf(b.list))) return `<details><summary>${esc(textOf(b.list).slice(18, -10))}</summary>`;
        this.about ??= textOf(b.list);
        return `<p>${this.inline(b.list)}</p>`;
      case "h": {
        const text = textOf(b.list);
        if (b.level === 1) {
          this.title = text;
          return `<h1>${this.inline(b.list)}</h1>`;
        }
        this.about ??= "";
        const anchor = anchorOf(text);
        const before = this.anchors.get(anchor) ?? 0;
        this.anchors.set(anchor, before + 1);
        const id = before === 0 ? anchor : `${anchor}-${before}`;
        return `<h${b.level} id="${id}">${this.inline(b.list)} <a class="anchor" href="#${id}" aria-label="Link to this heading">#</a></h${b.level}>`;
      }
      case "code":
        return `<pre><code>${esc(b.text)}</code></pre>`;
      case "list": {
        const tag = b.ordered ? "ol" : "ul";
        // A short entry isn't a paragraph of its own
        const items = b.items.map((item) => `<li>${item.map((x, i) => (i === 0 && x.kind === "p" ? this.inline(x.list) : this.block(x))).join("\n")}</li>`);
        return `<${tag}${b.ordered && b.start !== 1 ? ` start="${b.start}"` : ""}>\n${items.join("\n")}\n</${tag}>`;
      }
      case "quote":
        return `<blockquote>${this.blocks(b.blocks)}</blockquote>`;
      case "table": {
        const row = (cells: readonly (readonly Inline[])[], tag: "th" | "td") => `<tr>${cells.map((c) => `<${tag}>${this.inline(c)}</${tag}>`).join("")}</tr>`;
        const head = b.head.some((c) => c.length > 0) ? `<thead>${row(b.head, "th")}</thead>\n` : "";
        return `<div class="table"><table>\n${head}<tbody>\n${b.rows.map((r) => row(r, "td")).join("\n")}\n</tbody></table></div>`;
      }
      case "rule":
        return "<hr>";
    }
  }
}

const shortened = (text: string) => (text.length <= 160 ? text : `${text.slice(0, 160).replace(/\s+\S*$/, "")} …`);

/** File name → HTML. `files` is the folder with manual.css and the pictures, from the folder of the pages. */
export function guidePages(files: string, version: string): Map<string, string> {
  const all = groups();
  const names = ["README", ...new Set(all.flatMap((g) => g.guides.map(({ name }) => name)))];
  const known = new Set(names);
  return new Map(
    names.map((name): [string, string] => {
      const guide = new Guide(name, known, files);
      const body = guide.html();
      const menu = `<nav aria-label="Guides"><ul>
${entry("index.html", "Overview", name === "README")}
</ul>
${all.map((g) => `<h2>${esc(g.title)}</h2>\n<ul>\n${g.guides.map((o) => entry(fileOf(o.name), esc(o.label), o.name === name)).join("\n")}\n</ul>`).join("\n")}
</nav>`;
      const footer = `Written for the newest code. The last release is ${esc(version)}, and something new here can come with the next one. <a href="${ONLINE}${name}.md">This page on GitHub</a>`;
      return [fileOf(name), page({ title: name === "README" ? guide.title : `${guide.title} · Apiward guides`, about: shortened(guide.about || "Guides and reference for Apiward, the contract checker for OpenAPI and GraphQL."), css: `${files}manual.css`, part: "Guides", menu, body, footer })];
    }),
  );
}
