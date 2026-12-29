/** A path item can have a `$ref` and other fields next to it. OpenAPI leaves open what that means if both have the same one. */
import { get, isString, type ApiGraph, type Node, type Target } from "@apiward/engine";
import { derefPure } from "./diff/schema.ts";
import { HTTP_METHODS, operationsOf, type Family, type PathItemOperation } from "./types.ts";

const steps = new WeakMap<ApiGraph, WeakMap<Node, { readonly to: Target | undefined }>>();

/** What the `$ref` of a part leads to. Thousands of paths can share a chain. */
export function nextOf(graph: ApiGraph, part: Target): Target | undefined {
  let known = steps.get(graph);
  if (known === undefined) steps.set(graph, (known = new WeakMap()));
  let step = known.get(part.node);
  if (step === undefined) {
    const ref = get(part.node, "$ref");
    known.set(part.node, (step = { to: isString(ref) ? graph.resolve(part.doc, ref.value, part.node) : undefined }));
  }
  return step.to;
}

/**
 * The path item and what its `$ref` leads to, also over several steps. What is written next to a reference comes before
 * what it leads to, and counts if both have the same. The last one has a `$ref` only if that can't be followed, or
 * if there are more than `most`.
 */
export function partsOf(graph: ApiGraph, item: Target, most = Infinity): readonly Target[] {
  const parts: Target[] = [];
  const passed = new Set<Node>();
  for (let next: Target | undefined = item; next !== undefined && parts.length < most; ) {
    // Without those that only have texts next to the reference
    const part = derefPure(graph, next);
    if (passed.has(part.node)) break;
    passed.add(part.node);
    parts.push(part);
    next = nextOf(graph, part);
  }
  return parts;
}

/** What is next to the `$ref` of a path item and what that leads to, up to the first part that was seen before. */
export function unseenParts(graph: ApiGraph, item: Target, seen: Set<Node>): Target[] {
  const parts: Target[] = [];
  for (let next: Target | undefined = item; next !== undefined; ) {
    const [part] = partsOf(graph, next, 1) as [Target];
    if (seen.has(part.node)) break;
    seen.add(part.node);
    parts.push(part);
    next = nextOf(graph, part);
  }
  return parts;
}

/** Without a list of them: an item can have thousands. */
function hasOperations(node: Node, family: Family): boolean {
  if (HTTP_METHODS.some((method) => get(node, method) !== undefined)) return true;
  if (family !== "3.2") return false;
  const more = get(node, "additionalOperations");
  return get(node, "query") !== undefined || (more?.kind === "object" && more.entries.length > 0);
}

/** Those with parameters or operations. Paths that only have an extension next to the same reference share what is left. */
export function partsWithContent(parts: readonly Target[], family: Family): readonly Target[] {
  if (parts.length === 1) return parts;
  const found = parts.filter(({ node }) => get(node, "parameters") !== undefined || hasOperations(node, family));
  return found.length > 0 ? found : parts.slice(-1);
}

/** Also those that another part overrides, as they are read as well. */
function countOperations(node: Node): number {
  const more = get(node, "additionalOperations");
  return [...HTTP_METHODS, "query"].filter((method) => get(node, method) !== undefined).length + (more?.kind === "object" ? more.entries.length : 0);
}

/** Whether a part leads to something that can't be read. */
export function isCut(graph: ApiGraph, last: Target): boolean {
  return isString(get(last.node, "$ref")) && nextOf(graph, last) === undefined;
}

/** How much there is to read when each operation looks at all parts. Nothing without a reference that has more next to it. */
export function costOf(parts: readonly Target[], operations: number): number {
  if (parts.length === 1) return 0;
  const parameters = parts.reduce((n, { node }) => {
    const list = get(node, "parameters");
    return n + (list?.kind === "array" ? list.items.length : 0);
  }, parts.length);
  return parameters * (1 + operations) + parts.reduce((n, { node }) => n + countOperations(node), 0);
}

/** How much is in operations that several paths can share: each path reads it again. */
export function sizeOf(operations: readonly PathItemOperation[]): number {
  return operations.reduce((n, { node }) => {
    const [parameters, responses] = [get(node, "parameters"), get(node, "responses")];
    return n + 1 + (parameters?.kind === "array" ? parameters.items.length : 0) + (responses?.kind === "object" ? responses.entries.length : 0);
  }, 0);
}

/** The operations of all parts, each method once. An empty one next to a reference says nothing. */
export function operationsOfParts(parts: readonly Target[], family?: Family): (PathItemOperation & { readonly item: Target })[] {
  if (parts.length === 1) return parts.flatMap((item) => operationsOf(item.node, family).map((o) => ({ ...o, item })));
  const found = new Map<string, PathItemOperation & { readonly item: Target }>();
  for (const item of parts) for (const o of operationsOf(item.node, family)) if (o.node.kind === "object" && !found.has(o.method)) found.set(o.method, { ...o, item });
  return [...found.values()];
}
