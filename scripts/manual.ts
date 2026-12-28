/** The manual on the website: a page for each command, made from what `--help` prints. build-web.ts writes it to build/site/manual/, with each merge and not only for a release. */
import { COMMANDS, type CommandHelp } from "../packages/cli/src/help.ts";

const DOCS = "https://github.com/apiward/apiward/blob/main/docs/";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** The texts have line breaks for the terminal. */
const flow = (s: string) => esc(s.replace(/\n/g, " "));
const fileOf = (command: string) => `${command.replace(/ /g, "-")}.html`;
/** `--watch, -w` → `watch`: people link to these, so they must not change with the text. */
const anchorOf = (flag: string) => (/^-*([\w-]+)/.exec(flag)?.[1] ?? flag).toLowerCase().replace(/_/g, "-");
const isVariable = (flag: string) => /^[A-Z][A-Z_]+$/.test(flag);

function menu(current: string | undefined): string {
  const link = (file: string, text: string, here: boolean) => `<li><a href="${file}"${here ? ' aria-current="page"' : ""}>${text}</a></li>`;
  return `<nav aria-label="Commands"><ul>
${[link("index.html", "Overview", current === undefined), ...Object.keys(COMMANDS).map((name) => link(fileOf(name), `<code>${esc(name)}</code>`, name === current))].join("\n")}
</ul></nav>`;
}

function page(o: { title: string; about: string; css: string; version: string; command?: string; body: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="description" content="${flow(o.about)}">
<title>${esc(o.title)}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='3' fill='%232f5fd0'/%3E%3Ctext x='8' y='12' font-family='sans-serif' font-size='11' font-weight='700' text-anchor='middle' fill='white'%3EA%3C/text%3E%3C/svg%3E">
<link rel="stylesheet" href="${o.css}">
</head>
<body>
<a class="skip" href="#content">Skip to content</a>
<header><span class="brand"><a href="../">Apiward</a> <a href="index.html"><span>Manual</span></a></span> <span class="links"><a href="../playground/">Playground</a> <a href="${DOCS}README.md">Guides</a> <a href="https://github.com/apiward/apiward">GitHub</a></span></header>
<div class="columns">
${menu(o.command)}
<main id="content">
${o.body}
<footer>Made from the newest code. The last release is ${esc(o.version)}, and something new here can come with the next one. What your version has: <code>apiward ${o.command === undefined ? "" : `${esc(o.command)} `}--help</code></footer>
</main>
</div>
</body>
</html>
`;
}

const exits = (exit: string) => `<ul class="exits">
${exit.split(" · ").map((e) => `<li>${flow(e).replace(/^(\d+)/, "<code>$1</code>")}</li>`).join("\n")}
</ul>`;

function list(heading: string, rows: readonly (readonly [string, string])[]): string {
  if (rows.length === 0) return "";
  return `<h2>${heading}</h2>
<dl>
${rows.map(([flag, about]) => `<dt id="${anchorOf(flag)}"><a href="#${anchorOf(flag)}"><code>${esc(flag)}</code></a></dt>\n<dd>${flow(about)}</dd>`).join("\n")}
</dl>
`;
}

function commandPage(name: string, { takes, short, about, options = [], examples, exit, guide }: CommandHelp, css: string, version: string): string {
  const usage = `apiward ${name}${takes === undefined ? "" : ` ${takes}`}${options.length > 0 ? " [options]" : ""}`;
  return page({
    title: `apiward ${name} · Apiward manual`,
    about: short,
    css,
    version,
    command: name,
    body: `<h1><code>apiward ${esc(name)}</code></h1>
<p class="short">${flow(short)}</p>
<pre><code>${esc(usage)}</code></pre>
${about === undefined ? "" : `<p>${flow(about)}</p>\n`}${list("Options", options.filter(([flag]) => !isVariable(flag)))}${list("Environment variables", options.filter(([flag]) => isVariable(flag)))}<h2>Examples</h2>
${examples.map(([command, what]) => `<p class="what">${flow(what)}</p>\n<pre><code>${esc(command)}</code></pre>`).join("\n")}
<h2>Exit codes</h2>
${exits(exit)}
<p><a href="${DOCS}${guide}">Read the guide</a></p>`,
  });
}

function overview(css: string, version: string): string {
  return page({
    title: "Apiward manual",
    about: "All commands of Apiward, the contract checker for OpenAPI and GraphQL, with their options, examples and exit codes.",
    css,
    version,
    body: `<h1>Apiward manual</h1>
<p class="short">Apiward checks OpenAPI and GraphQL contracts, finds breaking changes, and runs mocks. This is the reference of its commands.</p>
<pre><code>npx apiward check openapi.yaml</code></pre>
<p>It needs Node.js 24 or later. <a href="${DOCS}getting-started.md">Getting started</a> leads through the first check, and <a href="${DOCS}flows.md">Flows</a> says which command to use when.</p>
<h2>Commands</h2>
<dl>
${Object.entries(COMMANDS).map(([name, { short }]) => `<dt><a href="${fileOf(name)}"><code>apiward ${esc(name)}</code></a></dt>\n<dd>${flow(short)}</dd>`).join("\n")}
</dl>
<h2>Exit codes</h2>
${exits("0 no errors · 1 rule violations · 2 breaking changes · 3 tool, input or config error")}
<p>The page of a command says which of them it uses, and for what.</p>
<h2>More</h2>
<ul>
<li><a href="${DOCS}configuration.md">Configuration</a>: every field of <code>.apiward.yaml</code></li>
<li><a href="${DOCS}reference.md">Rules and breaking changes</a>: what is checked, and why</li>
</ul>`,
  });
}

/** File name → HTML. `css` is the address of manual.css, from the folder of the pages. */
export function manualPages(css: string, version: string): Map<string, string> {
  return new Map([["index.html", overview(css, version)], ...Object.entries(COMMANDS).map(([name, help]): [string, string] => [fileOf(name), commandPage(name, help, css, version)])]);
}
