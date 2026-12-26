/** Who can call what: the credentials that each operation asks for, after everything that it inherits. */

/** Credentials that are needed together. */
export type AccessWay = readonly { readonly scheme: string; readonly scopes: readonly string[] }[];

/**
 * - `public`: the contract says that it needs no credentials
 * - `unsaid`: the contract says nothing about it, so nobody can tell whether that is intended
 * - `optional`: it works without credentials, and with them
 * - `protected`: it needs one of `ways`
 */
export type AccessKind = "public" | "unsaid" | "optional" | "protected";

export interface AccessOperation {
  readonly id?: string;
  readonly method: string;
  readonly path: string;
  readonly access: AccessKind;
  /** One of them is enough. */
  readonly ways: readonly AccessWay[];
  /** Whether the operation says it itself, or has it from the whole API. */
  readonly inherited: boolean;
}

export interface ApiAccess {
  readonly operations: readonly AccessOperation[];
  /** What the names mean, such as `API key in header "X-Key"`. Undefined if the contract doesn't describe it. */
  readonly schemes: Readonly<Record<string, string | null>>;
  readonly problems: readonly string[];
}
