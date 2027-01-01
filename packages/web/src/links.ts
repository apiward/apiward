/** References in the editor: where the one at the cursor leads, and what refers to a definition. Lines and columns count from 1. */
import { definitionAt, encodePointer, linkAt, nameOf, offsetAt, pointerOf, positionAt, usesOf, type ApiGraph, type Document, type FormatPack, type Link, type Target } from "@apiward/engine";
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
const titleOf = (target: Target) => {
  const { doc, pointer } = target;
  const last = pointer.at(-1) ?? pathOf(doc.uri).split("/").at(-1);
  const name = nameOf(target);
  // In a list, such as the extension of a GraphQL type that isn't defined
  return typeof last === "number" && name.end > name.start ? doc.text.slice(name.start, name.end) : String(last);
};

export interface LinkedApi {
  readonly graph: ApiGraph;
  readonly pack: Pick<FormatPack, "version" | "links">;
}

/** All references of the APIs. */
export const linksIn = (apis: readonly LinkedApi[]): Link[] => apis.flatMap(({ graph, pack }) => pack.links?.(graph, pack.version(graph)) ?? []);

export function answerLinks(apis: readonly LinkedApi[], links: readonly Link[], want: LinksWant): LinksFound {
  const doc = apis.flatMap(({ graph }) => [...graph.documents.values()]).find((d) => pathOf(d.uri) === want.path);
  if (doc === undefined) return {};
  const offset = offsetAt(doc.text, { line: want.line - 1, character: want.column - 1 });
  const target = want.what === "uses" ? definitionAt(links, doc.uri, offset) : linkAt(links.filter((l) => l.to !== undefined), doc.uri, offset)?.to;
  if (target === undefined) {
    const link = linkAt(links, doc.uri, offset);
    return link === undefined ? {} : { problem: link.problem ?? `"${link.ref}" leads nowhere, or to a file that isn't loaded` };
  }
  const name = titleOf(target);
  if (want.what === "definition") return { to: spotOf(target.doc, nameOf(target).start), name };
  // Two APIs can share a file
  const uses = [...new Map(usesOf(links, target).map((l) => [`${l.text.start} ${l.doc.uri}`, l])).values()];
  return { name, uses: uses.slice(0, MOST_USES).map((l) => ({ ...spotOf(l.doc, l.text.start), where: encodePointer(pointerOf(l)) })), ...(uses.length > MOST_USES ? { more: uses.length - MOST_USES } : {}) };
}
