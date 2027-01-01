/** The manual on the website: a page for each command, made from what `--help` prints. build-web.ts writes it to build/site/manual/, with each merge and not only for a release. */
import { COMMANDS, type CommandHelp } from "../packages/cli/src/help.ts";
import { examplesOf, fileOfExample } from "./examples.ts";
import { entry, esc, flow, page } from "./page.ts";

const fileOf = (command: string) => `${command.replace(/ /g, "-")}.html`;
/** `--watch, -w` → `watch`: people link to these, so they must not change with the text. */
const anchorOf = (flag: string) => (/^-*([\w-]+)/.exec(flag)?.[1] ?? flag).toLowerCase().replace(/_/g, "-");
const isVariable = (flag: string) => /^[A-Z][A-Z_]+$/.test(flag);

const menu = (current?: string) => `<nav aria-label="Commands"><ul>
${[entry("index.html", "Overview", current === undefined), ...Object.keys(COMMANDS).map((name) => entry(fileOf(name), `<code>${esc(name)}</code>`, name === current))].join("\n")}
</ul></nav>`;
const footer = (version: string, command = "") => `Made from the newest code. The last release is ${esc(version)}, and something new here can come with the next one. What your version has: <code>apiward ${command === "" ? "" : `${esc(command)} `}--help</code>`;
/** From here: "../guides/configuration.html#waivers". */
const guideAt = (guide: string) => `../guides/${guide.replace(/(?=#|$)/, ".html")}`;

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

/** Whole projects with this command, and what it prints there. */
function projects(name: string): string {
  const all = [...examplesOf(name)];
  return all.length === 0 ? "" : `<p>With files to copy, and what it prints:</p>
<ul>
${all.map(([example, title]) => `<li><a href="../guides/${fileOfExample(example)}">${esc(title)}</a></li>`).join("\n")}
</ul>
`;
}

function commandPage(name: string, { takes, short, about, options = [], examples, exit, guide }: CommandHelp, css: string, version: string): string {
  const usage = `apiward ${name}${takes === undefined ? "" : ` ${takes}`}${options.length > 0 ? " [options]" : ""}`;
  return page({
    title: `apiward ${name} · Apiward manual`,
    about: short,
    css,
    part: "Manual",
    menu: menu(name),
    footer: footer(version, name),
    body: `<h1><code>apiward ${esc(name)}</code></h1>
<p class="short">${flow(short)}</p>
<pre><code>${esc(usage)}</code></pre>
${about === undefined ? "" : `<p>${flow(about)}</p>\n`}${list("Options", options.filter(([flag]) => !isVariable(flag)))}${list("Environment variables", options.filter(([flag]) => isVariable(flag)))}<h2>Examples</h2>
${examples.map(([command, what]) => `<p class="what">${flow(what)}</p>\n<pre><code>${esc(command)}</code></pre>`).join("\n")}
${projects(name)}<h2>Exit codes</h2>
${exits(exit)}
<p><a href="${guideAt(guide)}">Read the guide</a></p>`,
  });
}

function overview(css: string, version: string): string {
  return page({
    title: "Apiward manual",
    about: "All commands of Apiward, the contract checker for OpenAPI and GraphQL, with their options, examples and exit codes.",
    css,
    part: "Manual",
    menu: menu(),
    footer: footer(version),
    body: `<h1>Apiward manual</h1>
<p class="short">Apiward checks OpenAPI and GraphQL contracts, finds breaking changes, and runs mocks. This is the reference of its commands.</p>
<pre><code>npx apiward check openapi.yaml</code></pre>
<p>It needs Node.js 24 or later. <a href="../guides/getting-started.html">Getting started</a> leads through the first check, and <a href="../guides/flows.html">Flows</a> says which command to use when.</p>
<h2>Commands</h2>
<dl>
${Object.entries(COMMANDS).map(([name, { short }]) => `<dt><a href="${fileOf(name)}"><code>apiward ${esc(name)}</code></a></dt>\n<dd>${flow(short)}</dd>`).join("\n")}
</dl>
<h2>Exit codes</h2>
${exits("0 no errors · 1 rule violations · 2 breaking changes · 3 tool, input or config error")}
<p>The page of a command says which of them it uses, and for what.</p>
<h2>More</h2>
<ul>
<li><a href="../guides/configuration.html">Configuration</a>: every field of <code>.apiward.yaml</code></li>
<li><a href="../guides/reference.html">Built-in rules</a> and <a href="../guides/change-kinds.html">kinds of changes</a>: what is checked, and why</li>
</ul>`,
  });
}

/** File name → HTML. `css` is the address of manual.css, from the folder of the pages. */
export function manualPages(css: string, version: string): Map<string, string> {
  return new Map([["index.html", overview(css, version)], ...Object.entries(COMMANDS).map(([name, help]): [string, string] => [fileOf(name), commandPage(name, help, css, version)])]);
}
