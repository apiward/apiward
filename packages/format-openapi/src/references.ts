import { get, isObject, isString, keysTo, MOST_HOPS, type ApiGraph, type ApiReferences, type ApiUse, type Node, type PointerSegment, type Reference, type Target, type TraceHopSource } from "@apiward/engine";
import { operationsOf, type Family } from "./types.ts";
import { walkParts } from "./walk.ts";

/** Uses that are listed: thousands of paths can share a path item with thousands of operations. */
const MOST_OPERATIONS = 100_000;

/**
 * Every reference of the parts that the rules look at, and the operations that they start from.
 * What is in extensions and examples is data, and security requirements name their scheme without a reference.
 */
export function referencesOf(graph: ApiGraph, family: Family, version: string): ApiReferences {
  const references: Reference[] = [];
  if (graph.entry === undefined) return { uses: [], references };
  walkParts(graph, family, version, {
    again: (start, at, known) => void references.push({ start, at, path: undefined, to: { doc: known.start.doc, node: known.step.node, pointer: [...known.start.pointer, ...keysTo(known.step)] } }),
    refer: (start, at, path, _, to) => void (to !== undefined && references.push({ start, at, path, to })),
  });
  return { ...usesOf(graph, graph.entry, family), references };
}

function usesOf(graph: ApiGraph, entry: Target["doc"], family: Family): Pick<ApiReferences, "uses" | "incomplete"> {
  const uses: ApiUse[] = [];
  for (const section of ["paths", "webhooks"] as const) {
    const all = get(entry.root, section);
    if (!isObject(all)) continue;
    // A webhook is a request that the API sends
    const [request, response] = section === "paths" ? (["input", "output"] as const) : (["output", "input"] as const);
    for (const e of all.entries) {
      if (section === "paths" ? !e.key.startsWith("/") : e.key.startsWith("x-")) continue;
      const through: TraceHopSource[] = [];
      const methods = new Set<string>();
      const passed = new Set<Node>();
      let item: Target | undefined = { doc: entry, node: e.value, pointer: [section, e.key] };
      while (item !== undefined && !passed.has(item.node)) {
        const { doc, node, pointer }: Target = item;
        passed.add(node);
        const part = (at: readonly PointerSegment[], value: Node | undefined, flows: ApiUse["parts"][number]["flows"]) => (value === undefined ? [] : [{ target: { doc, node: value, pointer: [...pointer, ...at] }, flows }]);
        const shared = [...part(["parameters"], get(node, "parameters"), [undefined, request]), ...part(["servers"], get(node, "servers"), [undefined])];
        const here = through.length === 0 ? undefined : { doc: entry, pointer: [section, e.key] };
        uses.push({ name: e.key, doc: entry, pointer: [section, e.key], through: [...through], parts: part([], node, [undefined]), alone: true });
        for (const { method, path, node: operation } of operationsOf(node, family)) {
          if (methods.has(method)) continue; // one beside the reference
          methods.add(method);
          if (uses.length >= MOST_OPERATIONS) return { uses, incomplete: true };
          const inside = (key: string, flows: ApiUse["parts"][number]["flows"]) => part([...path, key], get(operation, key), flows);
          uses.push({
            name: `${method} ${e.key}`,
            ...(here ?? { doc, pointer: [...pointer, ...path] }),
            through: [...through],
            parts: [...part(path, operation, [undefined]), ...shared, ...inside("parameters", [request]), ...inside("requestBody", [request]), ...inside("responses", [response]), ...inside("callbacks", ["input", "output"])],
          });
        }
        const ref = get(node, "$ref");
        const to: Target | undefined = isString(ref) && through.length < MOST_HOPS ? graph.resolve(doc, ref.value, node) : undefined;
        if (to !== undefined) through.push({ doc, pointer: [...pointer, "$ref"], to });
        item = to;
      }
    }
  }
  return { uses };
}
