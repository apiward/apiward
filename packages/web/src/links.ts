/** References in the editor: where the one at the cursor leads, and what refers to a definition. Lines and columns count from 1. */
import { encodePointer, positionAt, type ApiGraph, type Document, type Target } from "@apiward/engine";
import { definitionAt, linkAt, linksOf, nameOf, offsetAt, openapiPack, usesOf, type Link } from "@apiward/format-openapi";
import { pathOf } from "./run.ts";

export interface Spot {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export interface LinksWant extends Spot {
  /** Where the reference leads, or what refers to the definition. */
  readonly what: "definition" | "uses";
}

export interface LinksFound {
  readonly to?: Spot;
  /** Why there is nowhere to go. */
  readonly problem?: string;
  /** Of the definition. */
  readonly name?: string;
  readonly uses?: readonly (Spot & { readonly where: string })[];
  /** Uses that aren't listed. */
  readonly more?: number;
}

const MOST_USES = 500;

const spotOf = (doc: Document, offset: number): Spot => {
  const { line, column } = positionAt(doc, offset);
  return { path: pathOf(doc.uri), line, column };
};
const titleOf = ({ doc, pointer }: Target) => String(pointer.at(-1) ?? pathOf(doc.uri).split("/").at(-1));

/** The references of each API, for as long as its text is the same. */
export const linksIn = (graphs: readonly ApiGraph[]): Link[][] => graphs.map((graph) => linksOf(graph, openapiPack.version(graph)));

export function answerLinks(graphs: readonly ApiGraph[], all: readonly (readonly Link[])[], want: LinksWant): LinksFound {
  const uses = new Map<string, Spot & { readonly where: string }>();
  let [name, problem]: (string | undefined)[] = [];
  for (const [i, links] of all.entries()) {
    const doc = [...(graphs[i]?.documents.values() ?? [])].find((d) => pathOf(d.uri) === want.path);
    if (doc === undefined) continue;
    const offset = offsetAt(doc.text, { line: want.line - 1, character: want.column - 1 });
    const link = linkAt(links, doc.uri, offset);
    if (link !== undefined && link.to === undefined) problem = `"${link.ref}" leads nowhere, or to a file that isn't loaded`;
    if (want.what === "definition") {
      if (link?.to !== undefined) return { to: spotOf(link.to.doc, nameOf(link.to).start), name: titleOf(link.to) };
      continue;
    }
    const target = definitionAt(links, doc.uri, offset);
    if (target === undefined) continue;
    name ??= titleOf(target);
    // Two APIs can share a file
    for (const use of usesOf(links, target)) {
      const spot = spotOf(use.doc, use.node.range.start);
      uses.set(`${spot.path} ${spot.line} ${spot.column}`, { ...spot, where: encodePointer(use.pointer) });
    }
  }
  if (name !== undefined) return { name, uses: [...uses.values()].slice(0, MOST_USES), ...(uses.size > MOST_USES ? { more: uses.size - MOST_USES } : {}) };
  return problem !== undefined ? { problem } : {};
}
