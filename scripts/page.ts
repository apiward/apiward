/** What the pages of the manual and the guides have in common. */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** The texts have line breaks for the terminal. */
export const flow = (s: string) => esc(s.replace(/\n/g, " "));

/** An entry of the menu. `label` is HTML. */
export const entry = (file: string, label: string, isOpen: boolean) => `<li><a href="${file}"${isOpen ? ' aria-current="page"' : ""}>${label}</a></li>`;

/** `css` is the address of manual.css, from the folder of the page. `menu`, `body` and `footer` are HTML. */
export function page(o: { title: string; about: string; css: string; part: "Manual" | "Guides"; menu: string; body: string; footer: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
<meta name="description" content="${flow(o.about)}">
<title>${esc(o.title)}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='3' fill='%232f5fd0'/%3E%3Ctext x='8' y='12' font-family='sans-serif' font-size='11' font-weight='700' text-anchor='middle' fill='white'%3EA%3C/text%3E%3C/svg%3E">
<link rel="stylesheet" href="${o.css}">
</head>
<body>
<a class="skip" href="#content">Skip to content</a>
<header><span class="brand"><a href="../">Apiward</a> <a href="index.html"><span>${o.part}</span></a></span> <span class="links"><a href="../playground/">Playground</a> ${o.part === "Manual" ? '<a href="../guides/">Guides</a>' : '<a href="../manual/">Manual</a>'} <a href="https://github.com/apiward/apiward">GitHub</a></span></header>
<div class="columns">
${o.menu}
<main id="content">
${o.body}
<footer>${o.footer}</footer>
</main>
</div>
</body>
</html>
`;
}

/** Pages with another name now, in the manual and the guides. Releases that are out link to the old one. */
export const MOVED: ReadonlyMap<string, string> = new Map([["names.html", "dictionary.html"]]);
export const forwardTo = (file: string): string => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>This page has moved</title>
<meta http-equiv="refresh" content="0; url=${file}">
<link rel="canonical" href="${file}">
<p>This page has moved: <a href="${file}">${file}</a></p>
</html>`;
