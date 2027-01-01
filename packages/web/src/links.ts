/** References in the editor: where the one at the cursor leads, and what refers to a definition. Lines and columns count from 1. */
import { encodePointer, positionAt, type ApiGraph, type Document, type Target } from "@apiward/engine";
import { definitionAt, linkAt, linksOf, nameOf, offsetAt, openapiPack, pointerOf, usesOf, type Link } from "@apiward/format-openapi";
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

/** All references of the APIs. */
export const linksIn = (graphs: readonly ApiGraph[]): Link[] => graphs.flatMap((graph) => linksOf(graph, openapiPack.version(graph)));

export function answerLinks(graphs: readonly ApiGraph[], links: readonly Link[], want: LinksWant): LinksFound {
  const doc = graphs.flatMap((g) => [...g.documents.values()]).find((d) => pathOf(d.uri) === want.path);
  if (doc === undefined) return {};
  const offset = offsetAt(doc.text, { line: want.line - 1, character: want.column - 1 });
  const target = want.what === "uses" ? definitionAt(links, doc.uri, offset) : linkAt(links.filter((l) => l.to !== undefined), doc.uri, offset)?.to;
  if (target === undefined) {
    const link = linkAt(links, doc.uri, offset);
    return link === undefined ? {} : { problem: `"${link.ref}" leads nowhere, or to a file that isn't loaded` };
  }
  const name = titleOf(target);
  if (want.what === "definition") return { to: spotOf(target.doc, nameOf(target).start), name };
  // Two APIs can share a file
  const uses = [...new Map(usesOf(links, target).map((l) => [`${l.text.start} ${l.doc.uri}`, l])).values()];
  return { name, uses: uses.slice(0, MOST_USES).map((l) => ({ ...spotOf(l.doc, l.text.start), where: encodePointer(pointerOf(l)) })), ...(uses.length > MOST_USES ? { more: uses.length - MOST_USES } : {}) };
}
