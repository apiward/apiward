/** The places of a schema that name a type or directive, for editors. */
import { at, get, type ApiGraph, type Link, type Target, type TextRange } from "@apiward/engine";
import { modelWithExtended, namedType, type Loc } from "./model.ts";

/** Where the name is in a type such as `[Pet!]!`, which can have spaces and comments. */
function nameIn({ doc, node: { range } }: Loc): TextRange {
  const { text } = doc;
  let start = range.start;
  while (start < range.end && !/\w/.test(text[start] as string)) {
    const line = text[start] === "#" ? text.indexOf("\n", start) : start;
    start = line === -1 ? range.end : line + 1;
  }
  let end = start;
  while (end < range.end && /\w/.test(text[end] as string)) end++;
  return { start, end };
}

export function linksOf(graph: ApiGraph): Link[] {
  const model = modelWithExtended(graph);
  const links: Link[] = [];
  const targets = new Map<Loc, Target>();
  const targetOf = (loc: Loc): Target => {
    let target = targets.get(loc);
    if (target === undefined) {
      // A type that is only extended here has its name as its place
      const pointer = loc.pointer[0] === "typeExtensions" ? loc.pointer.slice(0, 2) : loc.pointer;
      targets.set(loc, (target = { doc: loc.doc, pointer, node: at(loc.doc.root, pointer) ?? loc.node }));
    }
    return target;
  };
  const add = (name: string, loc: Loc, text: TextRange, found: { readonly loc?: Loc; readonly builtin: boolean } | undefined) => {
    const isPart = found?.loc === undefined;
    const problem = found === undefined ? `"${name}" isn't defined in the files of this API` : `"${name}" is a part of GraphQL itself`;
    links.push({ doc: loc.doc, text, range: text, ref: name, from: { step: { node: loc.doc.root, key: "" }, path: loc.pointer }, ...(isPart ? { problem } : { to: targetOf(found.loc) }) });
  };
  for (const { type, loc } of model.typeRefs) {
    const name = namedType(type);
    add(name, loc, nameIn(loc), model.types.get(name));
  }
  for (const { name, loc } of model.named) add(name, loc, loc.node.range, model.types.get(name));
  for (const { name, loc } of model.directiveUses) add(name, loc, get(loc.node, "name")?.range ?? loc.node.range, model.directives.get(name));
  return links;
}
