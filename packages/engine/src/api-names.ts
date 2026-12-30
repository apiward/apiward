/** The names of an API and what they stand for, to compare them with those of other APIs. */

export interface NamedValue {
  readonly name: string;
  readonly in: "property" | "parameter";
  /** Its types without `null`, such as "integer" or "string (uuid)". Undefined if it can be anything. */
  readonly types?: readonly string[];
  readonly count: number;
  /** Where the first one is. Only made for what is shown: keys can be long, and thousands of names can be below one. */
  readonly place: () => { readonly uri: string; readonly pointer: string };
}

export interface ApiNames {
  /** One for each name with the same types. */
  readonly names: readonly NamedValue[];
  /** A reference that leads nowhere, so names can be missing. */
  readonly lost?: string;
  /** How many references lead to other servers, which are not asked. */
  readonly remote?: number;
}
