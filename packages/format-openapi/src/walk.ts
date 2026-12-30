/** Goes through the parts of an API that the rules look at, by their types, and to what they refer to. */
import { get, isArray, isObject, isString, type ApiGraph, type Node, type PointerSegment, type Step, type Target } from "@apiward/engine";
import { hasAnchors, mappingTarget } from "./assemble.ts";
import { typesFor, type Family } from "./types.ts";

/** Where a part is: a step below the start of a document, or of what a reference leads to. */
export interface Part {
  readonly start: Target;
  readonly step: Step;
}

export interface Walker {
  /** Each part once for each type that it is used as. */
  readonly part?: (start: Target, step: Step, type: string) => void;
  /** Here again, but not through a reference: an alias of YAML. */
  readonly again?: (start: Target, up: Step, known: Part) => void;
  /** `path`: where the text of the reference is, below the step. */
  readonly refer?: (start: Target, step: Step, path: readonly PointerSegment[], ref: string, to: Target | undefined) => void;
}

/** What is in extensions and examples is data. */
export function walkParts(graph: ApiGraph, family: Family, version: string, on: Walker): void {
  if (graph.entry === undefined) return;
  const { types, root } = typesFor(family);
  /** The first place of each node, by its type. */
  const seen = new Map<Node, Map<string, Part>>();
  const starts: { readonly start: Target; readonly type: string }[] = [{ start: { doc: graph.entry, node: graph.entry.root, pointer: [] }, type: root }];
  // The list grows: what a reference leads to comes after the document that has it
  for (const { start, type: first } of starts) {
    const stack: { readonly step: Step; readonly type: string }[] = [{ step: { node: start.node, key: "" }, type: first }];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const { step, type } = next;
      const { node } = step;
      let places = seen.get(node);
      if (places === undefined) seen.set(node, (places = new Map()));
      const known = places.get(type);
      if (known !== undefined) {
        if (step.up !== undefined) on.again?.(start, step.up, known);
        continue;
      }
      places.set(type, { start, step });
      const refer = (path: readonly PointerSegment[], ref: string, to: Target | undefined) => {
        on.refer?.(start, step, path, ref, to);
        if (to !== undefined) starts.push({ start: to, type });
      };
      const def = types[type];
      if (def === undefined) continue;
      on.part?.(start, step, type);
      if (node.kind === "object") {
        const ref = get(node, "$ref");
        if (isString(ref)) {
          refer(["$ref"], ref.value, graph.resolve(start.doc, ref.value, node));
          // Beside a reference, only these can have more
          if (type !== "PathItem" && (type !== "Schema" || !hasAnchors(version))) continue;
        }
        if (type === "Schema") {
          const dynamic = hasAnchors(version) ? get(node, "$dynamicRef") : undefined;
          if (isString(dynamic)) refer(["$dynamicRef"], dynamic.value, graph.resolve(start.doc, dynamic.value, node));
          const discriminator = get(node, "discriminator");
          const mapping = get(discriminator, "mapping");
          if (isObject(mapping)) for (const e of mapping.entries) if (isString(e.value)) refer(["discriminator", "mapping", e.key], e.value.value, mappingTarget(graph, start.doc, e.value));
          const fallback = family === "3.2" ? get(discriminator, "defaultMapping") : undefined;
          if (isString(fallback)) refer(["discriminator", "defaultMapping"], fallback.value, mappingTarget(graph, start.doc, fallback));
        }
        for (let i = node.entries.length - 1; i >= 0; i--) {
          const e = node.entries[i] as (typeof node.entries)[number];
          // The rules don't look into it, but `diff` compares it
          const content = type === "Schema" && e.key === "contentSchema" && hasAnchors(version) ? type : undefined;
          const child = content ?? def.properties?.[e.key] ?? (def.keyPattern === undefined || def.keyPattern.test(e.key) ? def.additionalProperties : undefined);
          if (child !== undefined) stack.push({ step: { node: e.value, key: e.key, up: step }, type: child });
        }
      } else if (isArray(node) && def.items !== undefined) {
        for (let i = node.items.length - 1; i >= 0; i--) stack.push({ step: { node: node.items[i] as Node, key: i, up: step }, type: def.items });
      }
    }
  }
}
