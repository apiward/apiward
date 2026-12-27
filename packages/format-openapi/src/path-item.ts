/** A path item can have a `$ref` and other fields next to it. OpenAPI leaves open what that means if both have the same one. */
import { get, isString, type ApiGraph, type Node, type Target } from "@apiward/engine";
import { derefPure } from "./diff/schema.ts";
import { operationsOf, type Family, type PathItemOperation } from "./types.ts";

/**
 * The path item and what its `$ref` leads to, also over several steps. What is written next to a reference comes before
 * what it leads to, and counts if both have the same. The last one has a `$ref` only if that can't be followed.
 */
export function partsOf(graph: ApiGraph, item: Target): readonly Target[] {
  const parts: Target[] = [];
  const passed = new Set<Node>();
  for (let next: Target | undefined = item; next !== undefined; ) {
    // Without those that only have texts next to the reference
    const part = derefPure(graph, next);
    if (passed.has(part.node)) break;
    passed.add(part.node);
    parts.push(part);
    const ref = get(part.node, "$ref");
    next = isString(ref) ? graph.resolve(part.doc, ref.value, part.node) : undefined;
  }
  return parts;
}

/** The operations of all parts, each method once. */
export function operationsOfParts(parts: readonly Target[], family?: Family): (PathItemOperation & { readonly item: Target })[] {
  if (parts.length === 1) return parts.flatMap((item) => operationsOf(item.node, family).map((o) => ({ ...o, item })));
  const found = new Map<string, PathItemOperation & { readonly item: Target }>();
  for (const item of parts) for (const o of operationsOf(item.node, family)) if (!found.has(o.method)) found.set(o.method, { ...o, item });
  return [...found.values()];
}
