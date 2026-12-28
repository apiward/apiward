/**
 * The diagrams of the guides as SVG, without a script on the page. It knows the
 * part of Mermaid that docs/ uses: `flowchart LR` with steps from left to right,
 * and `sequenceDiagram`. Anything else is an error, so that no page is built with
 * a diagram that is wrong.
 */
import { esc } from "./page.ts";

const LINE = 18;
const PAD = 12;
/** About the width of a text of 14 pixels. */
const widthOf = (lines: readonly string[]) => Math.ceil(Math.max(...lines.map((l) => l.length)) * 7);
const linesOf = (text: string) => text.split(/<br\s?\/?>/).map((l) => l.trim());
const plain = (text: string) => linesOf(text).join(" ");

/** Lines of text around a middle. */
const label = (x: number, y: number, lines: readonly string[], kind = "") =>
  `<text${kind === "" ? "" : ` class="${kind}"`} x="${x}" text-anchor="middle">${lines.map((l, i) => `<tspan x="${x}" y="${y + (i - (lines.length - 1) / 2) * LINE + 5}">${esc(l)}</tspan>`).join("")}</text>`;

/** The point of an arrow at x, y. `way`: 1 to the right, -1 to the left. */
const point = (x: number, y: number, way: 1 | -1) => `<path class="point" d="M${x} ${y}l${-8 * way} -4.5v9z"/>`;

const svg = (width: number, height: number, about: string, parts: readonly string[]) =>
  `<div class="diagram"><svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(about)}">\n${parts.join("\n")}\n</svg></div>`;

interface Step {
  readonly lines: readonly string[];
  readonly isQuestion: boolean;
  column: number;
  x: number;
  y: number;
}
interface Arrow {
  readonly from: string;
  readonly to: string;
  readonly text: string | undefined;
  readonly isDotted: boolean;
  isBoth: boolean;
}

/** The arrow at the start of a text, with what is written on it: `-->`, `-- no -->`, `-.->` or `-. "why" .->`. */
function arrowOf(text: string): { readonly text: string | undefined; readonly isDotted: boolean; readonly rest: string } | undefined {
  for (const [plain, start, end, isDotted] of [["-->", "-- ", " -->", false], ["-.->", '-. "', '" .->', true]] as const) {
    if (text.startsWith(plain)) return { text: undefined, isDotted, rest: text.slice(plain.length).trimStart() };
    const to = text.startsWith(start) ? text.indexOf(end, start.length) : -1;
    if (to !== -1) return { text: text.slice(start.length, to).trim(), isDotted, rest: text.slice(to + end.length).trimStart() };
  }
  return undefined;
}

function flowchart(lines: readonly string[]): string {
  const steps = new Map<string, Step>();
  const arrows: Arrow[] = [];
  const NODE = /^(\w+)(?:\["([^"]+)"\]|\{"([^"]+)"\})?/;
  for (const line of lines) {
    const node = (text: string): [string, string] => {
      const m = NODE.exec(text);
      if (m === null) throw new Error(`A diagram has a line that can't be drawn: ${line}`);
      const [all, id, box, question] = m as unknown as [string, string, string?, string?];
      const words = box ?? question;
      if (words !== undefined) steps.set(id, { lines: linesOf(words), isQuestion: question !== undefined, column: 0, x: 0, y: 0 });
      else if (!steps.has(id)) throw new Error(`A diagram uses ${id} before it says what it is: ${line}`);
      return [id, text.slice(all.length)];
    };
    let [from, rest] = node(line);
    while (rest.trim() !== "") {
      const arrow = arrowOf(rest.trimStart());
      if (arrow === undefined) throw new Error(`A diagram has a line that can't be drawn: ${line}`);
      const [to, left] = node(arrow.rest);
      const back = arrows.find((a) => a.from === to && a.to === from);
      if (back !== undefined) back.isBoth = true;
      else arrows.push({ from, to, text: arrow.text, isDotted: arrow.isDotted, isBoth: false });
      [from, rest] = [to, left];
    }
  }
  const at = (id: string) => steps.get(id) as Step;
  // Each step is one column after the last one that leads to it
  for (let round = 0, isMoved = true; isMoved; round++) {
    if (round > steps.size) throw new Error("A diagram has a circle, which can't be drawn");
    isMoved = false;
    for (const { from, to } of arrows) {
      if (at(to).column > at(from).column) continue;
      at(to).column = at(from).column + 1;
      isMoved = true;
    }
  }
  const far = arrows.find(({ from, to }) => at(to).column !== at(from).column + 1);
  if (far !== undefined) throw new Error(`A diagram has an arrow over other steps, which can't be drawn: ${far.from} to ${far.to}`);

  const columns = [...new Set([...steps.values()].map((s) => s.column))].sort((a, b) => a - b).map((c) => [...steps.values()].filter((s) => s.column === c));
  const boxHeight = Math.max(...[...steps.values()].map((s) => s.lines.length)) * LINE + 2 * PAD;
  const height = Math.max(...columns.map((c) => c.length)) * (boxHeight + 24) - 24 + 4;
  const widths = columns.map((c) => Math.max(...c.map((s) => widthOf(s.lines) + 2 * PAD + (s.isQuestion ? 16 : 0))));
  let x = 2;
  for (const [i, column] of columns.entries()) {
    const width = widths[i] as number;
    for (const [k, step] of column.entries()) {
      step.x = x + width / 2;
      step.y = height / 2 + (k - (column.length - 1) / 2) * (boxHeight + 24);
    }
    const texts = arrows.filter((a) => at(a.from).column === i && a.text !== undefined).map((a) => widthOf([a.text as string]) + 40);
    x += width + Math.max(44, ...texts);
  }
  const last = columns.length - 1;
  const width = Math.max(...(columns[last] as Step[]).map((s) => s.x)) + (widths[last] as number) / 2 + 2;
  const drawn = arrows.map(({ from, to, text, isDotted, isBoth }) => {
    const [a, b] = [at(from), at(to)];
    const [x1, x2] = [a.x + (widths[a.column] as number) / 2, b.x - (widths[b.column] as number) / 2];
    const middle = (x1 + x2) / 2;
    // The point of the way back isn't on the other arrows of the step
    const y1 = a.y + (isBoth && b.y !== a.y ? 12 * Math.sign(b.y - a.y) : 0);
    return [
      `<path class="${isDotted ? "line dotted" : "line"}" d="M${x1 + (isBoth ? 7 : 0)} ${y1}C${middle} ${y1} ${middle} ${b.y} ${x2 - 7} ${b.y}"/>`,
      point(x2, b.y, 1),
      ...(isBoth ? [point(x1, y1, -1)] : []),
      ...(text === undefined ? [] : [label(middle, (y1 + b.y) / 2, [text], "on-line")]),
    ].join("");
  });
  const boxes = [...steps.values()].map((s) => {
    const [w, h] = [widths[s.column] as number, boxHeight];
    const [l, t] = [s.x - w / 2, s.y - h / 2];
    const shape = s.isQuestion ? `<path class="box" d="M${l + 12} ${t}h${w - 24}l12 ${h / 2}l-12 ${h / 2}h${24 - w}l-12 ${-h / 2}z"/>` : `<rect class="box" x="${l}" y="${t}" width="${w}" height="${h}" rx="6"/>`;
    return shape + label(s.x, s.y, s.lines);
  });
  const about = arrows.map(({ from, to, text, isBoth }) => `${plain(at(from).lines.join(" "))} ${isBoth ? "↔" : "→"}${text === undefined ? "" : ` (${text})`} ${plain(at(to).lines.join(" "))}`).join("; ");
  return svg(width, height, about, [...drawn, ...boxes]);
}

function sequence(lines: readonly string[]): string {
  const people = new Map<string, string>();
  const rows: ({ readonly from: string; readonly to: string; readonly text: string; readonly isDotted: boolean } | { readonly over: readonly string[]; readonly text: string })[] = [];
  for (const line of lines) {
    const who = /^participant (\w+) as (.+)$/.exec(line);
    const said = /^(\w+)(--?)>>(\w+): (.+)$/.exec(line);
    const note = /^Note over (\w+(?:,\w+)?): (.+)$/.exec(line);
    if (who !== null) people.set(who[1] as string, who[2] as string);
    else if (said !== null) rows.push({ from: said[1] as string, to: said[3] as string, text: said[4] as string, isDotted: said[2] === "--" });
    else if (note !== null) rows.push({ over: (note[1] as string).split(","), text: note[2] as string });
    else throw new Error(`A diagram has a line that can't be drawn: ${line}`);
  }
  const names = [...people.keys()];
  const nameWidth = Math.max(...[...people.values()].map((p) => widthOf([p]))) + 2 * PAD;
  const gap = Math.max(nameWidth + 24, ...rows.map((r) => widthOf(linesOf(r.text)) + 40));
  const xOf = (id: string) => {
    if (!people.has(id)) throw new Error(`A diagram uses ${id}, which isn't a participant`);
    return 2 + nameWidth / 2 + names.indexOf(id) * gap;
  };
  const top = LINE + 2 * PAD + 2;
  let y = top + 12;
  const drawn: string[] = [];
  for (const row of rows) {
    const text = linesOf(row.text);
    const tall = text.length * LINE;
    if ("over" in row) {
      const xs = row.over.map(xOf);
      const [l, r] = [Math.min(...xs), Math.max(...xs)];
      const w = Math.max(r - l, widthOf(text)) + 2 * PAD;
      drawn.push(`<rect class="note" x="${(l + r) / 2 - w / 2}" y="${y}" width="${w}" height="${tall + 12}" rx="4"/>${label((l + r) / 2, y + tall / 2 + 6, text)}`);
      y += tall + 28;
      continue;
    }
    const [a, b] = [xOf(row.from), xOf(row.to)];
    const kind = row.isDotted ? "line dotted" : "line";
    if (a === b) {
      drawn.push(`<path class="${kind}" d="M${a} ${y + 8}h32v24h-25"/>${point(a, y + 32, -1)}<text x="${a + 42}" y="${y + 25}">${esc(plain(row.text))}</text>`);
      y += 52;
      continue;
    }
    const way = b > a ? 1 : -1;
    drawn.push(`${label((a + b) / 2, y + tall / 2, text, "on-line")}<path class="${kind}" d="M${a} ${y + tall + 6}H${b - 7 * way}"/>${point(b, y + tall + 6, way)}`);
    y += tall + 24;
  }
  const width = xOf(names.at(-1) as string) + nameWidth / 2 + 2;
  const heads = names.map((id) => `<path class="life" d="M${xOf(id)} ${top}V${y}"/><rect class="box" x="${xOf(id) - nameWidth / 2}" y="2" width="${nameWidth}" height="${top - 2}" rx="6"/>${label(xOf(id), top / 2 + 1, [people.get(id) as string])}`);
  const about = rows.map((r) => ("over" in r ? plain(r.text) : `${people.get(r.from)} → ${people.get(r.to)}: ${plain(r.text)}`)).join("; ");
  return svg(width, y + 4, about, [...heads, ...drawn]);
}

export function diagram(source: string): string {
  const [kind, ...lines] = source.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (kind === "flowchart LR") return flowchart(lines);
  if (kind === "sequenceDiagram") return sequence(lines);
  throw new Error(`This kind of diagram can't be drawn: ${kind}`);
}
