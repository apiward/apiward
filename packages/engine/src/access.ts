/** Who can call what: the credentials that each operation asks for, after everything that it inherits. */
import type { PointerSegment } from "./model.ts";

/** Credentials that are needed together. */
export type AccessWay = readonly { readonly scheme: string; readonly scopes: readonly string[] }[];

/**
 * - `public`: the contract says that it needs no credentials
 * - `unsaid`: the contract says nothing about it, so nobody can tell whether that is intended
 * - `optional`: it works without credentials, and with them
 * - `protected`: it needs one of the ways
 */
export type AccessKind = "public" | "unsaid" | "optional" | "protected";

/** Written once, however many operations have it: thousands can inherit a long one. */
export interface AccessRequirement {
  readonly access: AccessKind;
  /** One of them is enough. */
  readonly ways: readonly AccessWay[];
}

export interface AccessOperation {
  readonly id?: string;
  readonly method: string;
  readonly path: string;
  readonly access: AccessKind;
  /** The position in `requirements`. */
  readonly requirement: number;
  /** Whether the operation says it itself, or has it from the whole API. */
  readonly inherited: boolean;
}

export interface AccessScheme {
  /** Such as `API key in header "X-Key"`. */
  readonly about: string;
  /** Where credentials come from. Another one means that somebody else is trusted. */
  readonly addresses: readonly string[];
}

export interface ApiAccess {
  readonly operations: readonly AccessOperation[];
  readonly requirements: readonly AccessRequirement[];
  /** What the names mean. Null if the contract doesn't describe it. */
  readonly schemes: Readonly<Record<string, AccessScheme | null>>;
  /** Why the list can be wrong, or lack something. */
  readonly problems: readonly string[];
}

/** Told about each operation while the list is made, with what the list leaves out. */
export interface AccessVisitor {
  operation(operation: AccessOperation, requirement: AccessRequirement, place: AccessPlace): void;
  /** Operations that are there and not in the list, as a sentence. Without `path` or `methods`, nobody knows which. */
  unlisted(problem: string, path?: string, methods?: readonly string[]): void;
}

/** Where it is: its own `security`, or the operation if it inherits that. */
export interface AccessPlace {
  readonly uri: string;
  readonly pointer: readonly PointerSegment[];
  /** The same list for operations that share it. */
  readonly tags: readonly string[];
}
