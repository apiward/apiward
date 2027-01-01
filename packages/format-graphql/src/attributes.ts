/** What the operations of a schema have, for `require` in `.apiward.yaml`. */
import type { ApiGraph, OperationAttributes, OperationSource } from "@apiward/engine";
import { isNonNull, modelWithExtended } from "./model.ts";

export function attributesOf(graph: ApiGraph, _version: string, visit: (operation: OperationAttributes) => void, _problem: unknown, sources: ReadonlySet<OperationSource>): void {
  const model = modelWithExtended(graph);
  for (const [source, root] of model.operations) {
    const type = model.types.get(root.name);
    if (type === undefined || !sources.has(source as OperationSource)) continue;
    const onType = new Set(type.directives.map((d) => d.name));
    for (const { name, loc, args, directives, description } of type.fields.values()) {
      // Every server adds these
      if (name.startsWith("__")) continue;
      visit({
        source: source as OperationSource,
        method: source,
        path: `/${name}`,
        uri: loc.doc.uri,
        pointer: loc.pointer,
        isShared: false,
        tags: [],
        field: () => description !== undefined && description.trim() !== "",
        directive: (wanted) => onType.has(wanted) || directives.some((d) => d.name === wanted),
        argument: (wanted) => {
          const arg = args.get(wanted);
          return arg === undefined ? "missing" : isNonNull(arg.type) && arg.default === undefined ? "required" : "optional";
        },
        parameter: () => "missing",
        request: () => undefined,
        statuses: () => [],
        answers: () => [],
      });
    }
  }
}
