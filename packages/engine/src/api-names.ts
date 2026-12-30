/** The names of an API and what they stand for, to compare them with those of other APIs. */

export interface NamedValue {
  readonly name: string;
  readonly in: "property" | "parameter";
  /** Its types without `null`, such as "integer" or "string (uuid)". Undefined if it can be anything. */
  readonly types?: readonly string[];
  readonly count: number;
  /** Of the first one. */
  readonly uri: string;
  readonly pointer: string;
}

export interface ApiNames {
  /** One for each name with the same types. */
  readonly names: readonly NamedValue[];
}
