import {
  get,
  isArray,
  isObject,
  isString,
  type Document,
  type Node,
  type PointerSegment,
  type Rule,
  type RuleContext,
} from "@apiward/engine";
import { costOf, operationsOfParts, partsOf, partsWithContent, sizeOf } from "../path-item.ts";
import type { Family } from "../types.ts";
import { complianceMeta } from "./meta.ts";

interface Located {
  readonly doc: Document;
  readonly node: Node;
  readonly pointer: readonly PointerSegment[];
}

interface PathParam extends Located {
  readonly name: string;
}

/** Follow a `$ref` if the node is one; undefined if it can't be resolved. */
function deref(ctx: RuleContext, item: Located): Located | undefined {
  if (!isString(get(item.node, "$ref"))) return item;
  return ctx.resolve(item.doc, item.node);
}

/** `known` has the lists that were read: thousands of paths can refer to one path item. */
function pathParams(ctx: RuleContext, owner: Located, known: Map<Node, readonly PathParam[]>): readonly PathParam[] {
  const list = get(owner.node, "parameters");
  if (!isArray(list)) return NONE;
  const before = known.get(list);
  if (before !== undefined) return before;
  const out: PathParam[] = [];
  list.items.forEach((item, i) => {
    const p = deref(ctx, { doc: owner.doc, node: item, pointer: [...owner.pointer, "parameters", i] });
    if (p === undefined) return; // unresolved $ref: reported by ref-resolvable
    const name = get(p.node, "name");
    const where = get(p.node, "in");
    if (isString(name) && isString(where) && where.value === "path") out.push({ ...p, name: name.value });
  });
  known.set(list, out);
  return out;
}

type OperationNode = ReturnType<typeof operationsOfParts>[number];

/** What a path item declares, with what its `$ref` leads to, whatever paths refer to it. */
class Item {
  /** Its own path parameters and those of its operations, each once, by name. */
  readonly params = new Map<string, PathParam[]>();
  private operations = 0;
  private leftOut = 0;
  private readonly used = new Map<string, number>();
  private readonly found = new Map<string, (readonly OperationNode[])[]>();
  /** How many operations have a parameter with this name themselves. */
  private readonly having = new Map<string, number>();
  private readonly shared: ReadonlySet<string>;
  /** Operations with the same list, which YAML aliases can give to thousands of them. */
  private readonly groups = new Map<readonly PathParam[], { readonly names: ReadonlySet<string>; readonly operations: OperationNode[] }>();

  constructor(ctx: RuleContext, parts: readonly Located[], operations: readonly OperationNode[], known: Map<Node, readonly PathParam[]>) {
    const seen = new Set<Node>();
    const add = (list: readonly PathParam[]) => {
      for (const p of list) {
        if (seen.has(p.node)) continue;
        seen.add(p.node);
        const same = this.params.get(p.name);
        if (same === undefined) this.params.set(p.name, [p]);
        else same.push(p);
      }
    };
    const shared = parts.flatMap((part) => pathParams(ctx, part, known));
    this.shared = new Set(shared.map((p) => p.name));
    add(shared);
    for (const op of operations) {
      if (!isObject(op.node)) continue;
      const own = pathParams(ctx, { doc: op.item.doc, node: op.node, pointer: [...op.item.pointer, ...op.path] }, known);
      this.operations++;
      const group = this.groups.get(own);
      if (group !== undefined) group.operations.push(op);
      else {
        this.groups.set(own, { names: new Set(own.map((p) => p.name)), operations: [op] });
        add(own);
      }
    }
    for (const { names, operations } of this.groups.values()) for (const name of names) this.having.set(name, (this.having.get(name) ?? 0) + operations.length);
  }

  lackingCount(name: string): number {
    return this.shared.has(name) ? 0 : this.operations - (this.having.get(name) ?? 0);
  }

  /** For a path that can't be listed. Nothing looks at each parameter for each path. */
  leaveOut(names: ReadonlySet<string>): void {
    this.leftOut++;
    for (const name of names) this.used.set(name, (this.used.get(name) ?? 0) + 1);
  }

  /** The parameters that such paths don't use, with how many. */
  unused(): (readonly [PathParam, number])[] {
    return [...this.params].flatMap(([name, same]) => same.map((p) => [p, this.leftOut - (this.used.get(name) ?? 0)] as const));
  }

  /** The operations that lack a parameter with this name, in lists. */
  lacking(name: string): (readonly OperationNode[])[] {
    if (this.lackingCount(name) === 0) return [];
    const found = this.found.get(name) ?? [...this.groups.values()].flatMap(({ names, operations }) => (names.has(name) ? [] : [operations]));
    this.found.set(name, found);
    return found;
  }
}

/** Characters of places and paths. A short file can have endlessly many. */
const MOST_REPORTED = 5_000_000;
/** Parts, parameters and operations to read again for paths that have more next to a `$ref`: many can share a long chain. */
const MOST_READ = 1_000_000;

const NONE: readonly PathParam[] = [];

export function pathParamsDeclared(family: Family): Rule {
  return {
    meta: complianceMeta(
      family,
      "path-params-declared",
      "path-templating",
      "Every {variable} in a path must be declared as a required path parameter, and every path parameter must appear in the path; otherwise generated clients and servers can't bind the URL.",
    ),
    create: (ctx) => {
      const reported = new Set<Node>();
      const shared: PathParam[] = [];
      const lists = new Map<Node, readonly PathParam[]>();
      const items = new Map<Node, Item>();
      const checkRequired = (p: PathParam) => {
        const required = get(p.node, "required");
        if ((required?.kind === "scalar" && required.value === true) || reported.has(p.node)) return;
        reported.add(p.node);
        ctx.reportAt(p.doc, p.pointer, p.node, `Path parameter "${p.name}" must be marked "required: true"`, undefined, () => [
          { title: "Mark it as required", doc: p.doc, change: required === undefined ? { add: "required", value: true, at: p.pointer, after: ["in", "name"] } : { set: true, at: [...p.pointer, "required"] }, safe: true },
        ]);
      };
      return {
      visit: {
        // Shared parameters that no path may use. The official 3.2 schema misses an unused shared parameter that has "content"
        Parameter: (p, visit) => {
          const name = get(p, "name");
          const where = get(p, "in");
          const unseen = family === "2.0" ? visit.pointer[0] === "parameters" : family === "3.2" && visit.pointer[0] === "components" && get(p, "schema") === undefined;
          if (unseen && isString(name) && isString(where) && where.value === "path") {
            shared.push({ doc: visit.doc, node: p, pointer: visit.pointer, name: name.value });
          }
        },
        Paths: (paths, visit) => {
          if (!isObject(paths)) return;
          let left = MOST_REPORTED;
          let toRead = MOST_READ;
          let unread = 0;
          /** By parameter or path item, so that a waiver for it counts for them too. */
          const more = new Map<Node, { readonly item: Located; count: number }>();
          const leaveOut = (item: Located, count: number) => {
            const known = more.get(item.node);
            if (known === undefined) more.set(item.node, { item, count });
            else known.count += count;
          };
          /** False once there are too many. The others are counted. */
          const hasRoom = (pointer: readonly PointerSegment[], template: string) => {
            if (left > 0) left -= 100 + template.length + pointer.reduce((n: number, segment) => n + String(segment).length, 0);
            return left > 0;
          };
          for (const entry of paths.entries) {
            if (!entry.key.startsWith("/")) continue;
            const template = entry.key;
            const names = [...template.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1] as string);
            const inTemplate = new Set(names);
            if (family === "3.2" && inTemplate.size < names.length) {
              const before = new Set<string>();
              const twice = names.find((n) => before.size === before.add(n).size);
              ctx.report(visit, { message: `Path "${template}" uses {${twice}} more than once`, onKey: template });
            }
            const all = partsOf(ctx.graph, { doc: visit.doc, node: entry.value, pointer: [...visit.pointer, template] }, toRead > 0 ? Infinity : 2);
            if (toRead <= 0 && all.length > 1) {
              unread++;
              continue;
            }
            const last = all.at(-1);
            if (last === undefined || deref(ctx, last) === undefined) continue; // reported by ref-resolvable
            const parts = partsWithContent(all, family);
            const item = parts[0] as Located;
            if (!isObject(item.node)) continue;
            if (all.length > 1) toRead -= all.length;

            // Thousands of paths can refer to one path item with thousands of operations
            let known = items.get(item.node);
            if (known === undefined) {
              const operations = operationsOfParts(parts, family);
              if (parts.length > 1) toRead -= costOf(parts, 0) + sizeOf(operations);
              items.set(item.node, (known = new Item(ctx, parts, operations, lists)));
              for (const same of known.params.values()) same.forEach(checkRequired);
            }
            if (left <= 0) {
              known.leaveOut(inTemplate);
              for (const name of inTemplate) leaveOut(item, known.lackingCount(name));
              continue;
            }
            for (const [name, same] of known.params) {
              if (inTemplate.has(name)) continue;
              for (const [i, p] of same.entries()) {
                if (!hasRoom(p.pointer, template + name)) {
                  for (const other of same.slice(i)) leaveOut(other, 1);
                  break;
                }
                ctx.reportAt(p.doc, p.pointer, p.node, `Path parameter "${name}" does not appear in the path template "${template}"`);
              }
            }
            for (const name of inTemplate) {
              if (left <= 0) {
                leaveOut(item, known.lackingCount(name));
                continue;
              }
              for (const operations of known.lacking(name)) for (const [i, op] of operations.entries()) {
                const owner = op.item;
                if (!hasRoom([...owner.pointer, ...op.path], template)) {
                  leaveOut(item, operations.length - i);
                  break;
                }
                ctx.reportAt(
                  owner.doc,
                  [...owner.pointer, ...op.path.slice(0, -1)],
                  op.path.length > 1 ? (get(owner.node, "additionalOperations") as Node) : owner.node,
                  `${op.method} ${template} uses {${name}} but declares no "in: path" parameter named "${name}"`,
                  op.path[op.path.length - 1] as string,
                  () => {
                    const parameter = { name, in: "path", required: true, ...(family === "2.0" ? { type: "string" } : { schema: { type: "string" } }) };
                    const at = [...owner.pointer, ...op.path];
                    // One that can't be read may be this one
                    const unclear = hasUnclear(ctx, owner.doc, op.node) || parts.some((part) => hasUnclear(ctx, part.doc, part.node));
                    const decision = unclear ? { decision: true } : {};
                    const title = `Declare the path parameter "${name}"`;
                    return [
                      get(op.node, "parameters") === undefined
                        ? { title, doc: owner.doc, change: { add: "parameters", value: [parameter], at, after: ["description", "summary", "operationId", "tags"] }, ...decision }
                        : { title, doc: owner.doc, change: { append: parameter, at: [...at, "parameters"] }, ...decision },
                    ];
                  },
                );
              }
            }
          }
          if (unread > 0) ctx.report(visit, { message: `The path parameters of ${unread.toLocaleString("en-US")} paths weren't checked: too many paths have a $ref with more next to it, and share long chains or many operations` });
          // The number makes it another problem for a baseline once there are others
          for (const item of items.values()) for (const [p, count] of item.unused()) leaveOut(p, count);
          for (const { item, count } of more.values()) if (count > 0) ctx.reportAt(item.doc, item.pointer, item.node, `${count.toLocaleString("en-US")} more path parameters are missing or unused than can be listed; correct the listed ones first`);
        },
      },
      end: () => shared.forEach(checkRequired),
      };
    },
  };
}

/** Whether a list of parameters has one without a usable name and place: misspelled, or a `$ref` that leads nowhere. */
function hasUnclear(ctx: RuleContext, doc: Document, owner: Node): boolean {
  const list = get(owner, "parameters");
  if (!isArray(list)) return false;
  return list.items.some((item) => {
    const p = isString(get(item, "$ref")) ? ctx.resolve(doc, item)?.node : item;
    const where = get(p, "in");
    return !isString(get(p, "name")) || !isString(where) || !["path", "query", "header", "cookie", "querystring", "body", "formData"].includes(where.value);
  });
}
