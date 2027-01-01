/** The fields and arguments of a schema with their types, for the data dictionary. */
import type { ApiGraph, ApiNames, NamedValue, NamePlace } from "@apiward/engine";
import { modelWithExtended, type Loc, type SchemaModel } from "./model.ts";

/** `ID` says nothing about what it is: it can be a number, a UUID or any other text. */
const SCALARS: Readonly<Record<string, string>> = { String: "string", Int: "integer", Float: "number", Boolean: "boolean" };

/** Undefined if it can be anything, as for the scalars of a team. */
function typeOf(type: string, types: SchemaModel["types"]): string | undefined {
  if (type.startsWith("[")) return "array";
  const name = type.replace(/!$/, "");
  const found = types.get(name);
  // Generated schemas can also declare those that are built in
  if (found === undefined || found.kind === "SCALAR") return Object.hasOwn(SCALARS, name) ? SCALARS[name] : undefined;
  return found.kind === "ENUM" ? "string" : "object";
}

export function namesOf(graph: ApiGraph): ApiNames {
  const model = modelWithExtended(graph);
  // Their fields are what the API can do, as operation IDs are, and not data
  const roots = new Set([...model.operations.values()].map((o) => o.name));
  const found = new Map<string, { readonly name: string; readonly in: NamePlace; readonly type: string | undefined; readonly places: Loc[]; about?: string }>();
  const add = (place: NamePlace, { name, type, loc, description }: { readonly name: string; readonly type: string; readonly loc: Loc; readonly description?: string }) => {
    if (name.startsWith("__")) return;
    const is = typeOf(type, model.types);
    const key = `${place} ${is ?? ""} ${name}`;
    let known = found.get(key);
    if (known === undefined) found.set(key, (known = { name, in: place, type: is, places: [] }));
    known.places.push(loc);
    if (known.about === undefined && description !== undefined && description.trim() !== "") known.about = description;
  };
  for (const type of model.types.values()) {
    for (const field of type.fields.values()) {
      if (!roots.has(type.name)) add("field", field);
      for (const arg of field.args.values()) add("argument", arg);
    }
    for (const field of type.inputFields.values()) add("field", field);
  }
  return {
    names: [...found.values()].map(({ name, in: place, type, places, about }): NamedValue => ({
      name,
      in: place,
      ...(type !== undefined ? { types: [type] } : {}),
      count: places.length,
      ...(about !== undefined ? { about } : {}),
      place: (i) => {
        const { doc, pointer } = places[i] as Loc;
        return { uri: doc.uri, path: pointer };
      },
    })),
  };
}
