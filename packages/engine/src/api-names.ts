/** The names of an API and what they stand for, to compare them with those of other APIs and of the dictionary. */
import type { PointerSegment } from "./model.ts";

export interface NamedValue {
  readonly name: string;
  readonly in: "property" | "parameter";
  /** Its types without `null`, such as "integer" or "string (uuid)". Undefined if it can be anything, empty if it is only `null`. */
  readonly types?: readonly string[];
  readonly count: number;
  /** Where the first one is: the property, or the parameter. */
  readonly place: () => { readonly uri: string; readonly path: readonly PointerSegment[] };
}

export interface ApiNames {
  /** One for each name with the same types. */
  readonly names: readonly NamedValue[];
  /** A reference that leads nowhere, so names can be missing. */
  readonly lost?: string;
  /** How many references lead to other servers, which are not asked. */
  readonly remote?: number;
}
