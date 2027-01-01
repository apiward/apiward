/** The names of an API and what they stand for, to compare them with those of other APIs and of the dictionary. */
import type { PointerSegment } from "./model.ts";

export const PLACES = ["property", "query", "path", "form", "header", "cookie", "field", "argument"] as const;
export type NamePlace = (typeof PLACES)[number];
/** Many headers and cookies have names that no team chose, and GraphQL is often written in another way than the rest, so these only count if somebody asks for them. */
export const USUAL_PLACES: readonly NamePlace[] = ["property", "query", "path", "form"];
/** A team can write parameters in another way than properties. */
export const styleOf = (place: NamePlace): "property" | "parameter" | "header" | "cookie" | "graphql" => (place === "query" || place === "path" || place === "form" ? "parameter" : place === "field" || place === "argument" ? "graphql" : place);

export const isForGraphql = (places: readonly NamePlace[]): boolean => places.some((place) => styleOf(place) === "graphql");

export interface NamedValue {
  readonly name: string;
  readonly in: NamePlace;
  /** Its types without `null`, such as "integer" or "string (uuid)". Undefined if it can be anything, empty if it is only `null`. */
  readonly types?: readonly string[];
  readonly count: number;
  /** What a description says that it is. */
  readonly about?: string;
  /** Where one of them is, from 0 to `count`: the property, the parameter, or the header of an answer. */
  readonly place: (index: number) => { readonly uri: string; readonly path: readonly PointerSegment[] };
}

export interface ApiNames {
  /** One for each name with the same types in the same place. */
  readonly names: readonly NamedValue[];
  /** A reference that leads nowhere, so names can be missing. */
  readonly lost?: string;
  /** How many references lead to other servers, which are not asked. */
  readonly remote?: number;
}
