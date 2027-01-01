import type { OperationAttributes, OperationSource } from "./require.ts";
import type { AccessVisitor, ApiAccess } from "./access.ts";
import type { ApiNames } from "./api-names.ts";
import type { Link } from "./links.ts";
import type { Fix } from "./fix.ts";
import type { Host } from "./host.ts";
import type { ApiDocs, Meaning } from "./docs.ts";
import type { ApiTools } from "./tools.ts";
import type { ApiReferences } from "./trace.ts";
import type { RawChange } from "./diff/types.ts";
import type { ApiTraffic, TrafficOptions, TrafficRule } from "./traffic.ts";
import type { ApiCases } from "./cases.ts";
import type { ApiMock, MockOptions } from "./mock.ts";
import type { Severity } from "./issue.ts";
import type { Document, Node, PointerSegment } from "./model.ts";
import type { ChangeCatalog } from "./diff/types.ts";
import type { Rule } from "./rules.ts";

/** A problem found while reading or assembling an API, before rules run. */
export interface Diagnostic {
  readonly ruleId: string;
  readonly message: string;
  readonly uri: string;
  /** Offset range in the file (UTF-16 offsets); omit when unknown. */
  readonly start?: number;
  readonly end?: number;
  readonly why?: string;
  readonly docs?: string;
  /** Default "error". Use "warn" for problems that don't stop the file being read (ADR 0009). */
  readonly severity?: Severity;
}

export interface ParseResult {
  /** Missing when the file could not be parsed at all. */
  readonly doc?: Document;
  readonly diagnostics: readonly Diagnostic[];
}

/** Where a reference points to. */
export interface Target {
  readonly doc: Document;
  readonly node: Node;
  readonly pointer: readonly PointerSegment[];
}

/** One API, assembled from its files (ADR 0004). */
export interface ApiGraph {
  /** Missing when the entry file could not be read or parsed (see diagnostics). */
  readonly entry?: Document;
  readonly documents: ReadonlyMap<string, Document>;
  /** Problems found while loading files (parse errors, missing files). */
  readonly diagnostics: readonly Diagnostic[];
  /**
   * File-set formats (GraphQL SDL): every document whose root is walked as the
   * root type. Omitted for entry-plus-references formats, where only `entry` is.
   */
  readonly roots?: readonly Document[];
  /** Other files that are deployed with the API, such as Kong's plugins. Only some rules look at them: see `readsCompanions`. */
  readonly companions?: readonly Document[];
  /** Resolve a reference string found in `from`. Undefined if it can't be resolved. `node` is the reference, or the
   * object that has it: where it is can change what it means (below an `$id`). */
  resolve(from: Document, ref: string, node?: Node): Target | undefined;
}

/**
 * Semantic type tree (ADR 0005, 0007): how the walker knows what each node *is*.
 * Type names are format-specific ("Operation", "Schema", …).
 */
/**
 * Shared concepts (architecture §4, FR-FMT-4): one rule can target the same idea
 * in every format that maps it. Rules visit them with `visit: { "concept:Field": fn }`.
 */
export type Concept = "Operation" | "Type" | "Field" | "Argument" | "EnumValue" | "Deprecation" | "Description";
export const CONCEPTS: readonly Concept[] = ["Operation", "Type", "Field", "Argument", "EnumValue", "Deprecation", "Description"];

/** Visit key for a shared concept: `concept:Field`. */
export function conceptKey(concept: Concept): string {
  return `concept:${concept}`;
}

/** A shared-concept node computed by a pack (for concepts that depend on names, not tree shape). */
export interface ConceptNode {
  readonly concept: Concept;
  readonly doc: Document;
  readonly pointer: readonly PointerSegment[];
  readonly node: Node;
  /** The node's format-specific semantic type, when it has one. */
  readonly type?: string;
}

export interface TypeDef {
  /** Known keys and the type of their value. */
  readonly properties?: Readonly<Record<string, string>>;
  /** Type of the values of all other keys (maps such as `paths` or `schemas`). */
  readonly additionalProperties?: string;
  /** Only keys matching this pattern use `additionalProperties`. */
  readonly keyPattern?: RegExp;
  /** Type of array items. */
  readonly items?: string;
  /**
   * Discriminator (ADR 0009): the node's type is chosen by the value of its `key`
   * property, e.g. `{ key: "kind", types: { ENUM: "EnumType" } }`; without `key`, by
   * the scalar node's own value as a string (`{ types: { true: "Deprecation" } }`).
   * Values not listed keep this type. Applied once, before visiting.
   */
  readonly select?: { readonly key?: string; readonly types: Readonly<Record<string, string>> };
  /** Shared concepts every node of this type represents (structural mapping). */
  readonly concepts?: readonly Concept[];
  /**
   * Shared concepts of the children reached through `additionalProperties` or `items`
   * of this type, when the child's own type is too general to say (an OpenAPI property
   * is a Schema, but as a member of `properties` it is a Field).
   */
  readonly childConcepts?: readonly Concept[];
}

export interface SemanticTypeTree {
  readonly root: string;
  readonly types: Readonly<Record<string, TypeDef>>;
}

export interface VersionProblem {
  readonly message: string;
  readonly why: string;
  readonly howToFix: string;
  readonly docs: string;
  readonly node: Node;
  readonly fixes: () => readonly Fix[];
}

/** What a client says in its own queries that it uses of an API. */
export interface ClientQueries {
  /** Why they can't be looked at, so that a change that matters could be missed. */
  readonly problems: readonly { readonly uri: string; readonly message: string }[];
  /** What the API doesn't have, though they ask for it. */
  readonly mistakes: readonly { readonly uri: string; readonly message: string }[];
  /** Whether a change of the API matters to them. "maybe": it depends on the values of variables. */
  uses(change: RawChange): "yes" | "maybe" | "no";
}

export interface FormatPack {
  readonly id: string;
  /** Confidence 0–1 that this text is in this format. */
  detect(uri: string, text: string): number;
  parse(text: string, uri: string): ParseResult;
  /** Load the entry file and everything it references. `prepare` can change the entry file before its references are looked up; formats without references leave it out. */
  assemble(entryUri: string, host: Host, prepare?: (entry: Document) => Document): Promise<ApiGraph>;
  /** Format version, e.g. "3.1.0"; undefined if it can't be determined. */
  version(graph: ApiGraph): string | undefined;
  /** Versions this pack understands; others produce an "unsupported version" issue. */
  supports(version: string): boolean;
  /** What is wrong with a version that isn't supported, when it is only written wrong. */
  misspelledVersion?(graph: ApiGraph, version: string): VersionProblem | undefined;
  types(version: string): SemanticTypeTree;
  /** The reference string if this node is a reference (e.g. OpenAPI `$ref`). */
  refOf(node: Node): string | undefined;
  /**
   * A reference that applies together with the rest of its node (JSON Schema `$dynamicRef`), and the key it is
   * under. The node is visited like any other, and so is the target, with the same type.
   */
  refBeside?(node: Node, type: string, version: string): { readonly key: string; readonly ref: string } | undefined;
  /**
   * Texts in a node that name nodes of the same type in other files, and such as in the `mapping` of a `discriminator`.
   * Those that lead somewhere are visited like references. The others are for a rule of the format to report.
   */
  alsoNames?(graph: ApiGraph, node: Node, type: string): readonly string[] | undefined;
  /** Built-in, locked spec-compliance rules. */
  compliance(version: string): readonly Rule[];
  /** Namespaces of specification rules, one for each version: `oas3.0/x` and `oas3.1/x` are the same rule to a baseline or waiver. */
  readonly versionNamespaces?: readonly string[];
  /** Load an API that is a set of files rather than an entry plus references (GraphQL). */
  assembleFiles?(uris: readonly string[], host: Host): Promise<ApiGraph>;
  /**
   * For such formats: whether a file defines the API's entry point ("root"), other definitions ("part"), or
   * none at all ("other": GraphQL queries of a client). Used to find the APIs in a project.
   */
  fileRole?(text: string): "root" | "part" | "other";
  /** Rules in the `apiward:recommended` pack for this format (FR-CP-1); not locked. */
  recommended?(version: string): readonly Rule[];
  /** More built-in rules, by the name that comes after `apiward:` in `extends`, such as "kong". Not locked. */
  readonly optional?: Readonly<Record<string, (version: string) => readonly Rule[]>>;
  /** Breaking-change detection (FR-BC, FR-FMT-7). */
  readonly diff?: ChangeCatalog;
  /** The operations of an API and all references, to say how a place is reached. Missing for a format without references. */
  references?(graph: ApiGraph, version: string): ApiReferences;
  /** All places that name another one, for editors. */
  links?(graph: ApiGraph, version: string | undefined): readonly Link[];
  /** Answers requests as the API would (ADR 0008). */
  mock?(graph: ApiGraph, version: string, options: MockOptions): ApiMock;
  /** Requests at the limits of the contract, to test an implementation with. The same seed gives the same ones. */
  cases?(graph: ApiGraph, version: string, seed: number): ApiCases;
  /** The credentials that each operation asks for. */
  access?(graph: ApiGraph, version: string, visitor?: AccessVisitor): ApiAccess;
  /** What each operation of `sources` has, for what a project requires. `problem` gets what can't be looked at: during `visit` for what was just asked, and after it for the whole API, or for a path that can't be read. */
  attributes?(graph: ApiGraph, version: string, visit: (operation: OperationAttributes) => void, problem: (text: string, path?: string, source?: OperationSource) => void, sources: ReadonlySet<OperationSource>): void;
  /** Its properties and parameters with their types, to compare them with those of other APIs. */
  names?(graph: ApiGraph, version: string): ApiNames;
  /** What the queries of a client use. Missing for a format whose clients have no such files. */
  queries?(graph: ApiGraph, files: readonly { readonly uri: string; readonly text: string }[]): ClientQueries;
  /** Compares recorded requests and answers with the API (FR-MOCK-9). */
  traffic?(graph: ApiGraph, version: string, options?: TrafficOptions): ApiTraffic;
  /** The rules that `traffic` can break. */
  readonly trafficRules?: readonly TrafficRule[];
  /** What readers of the API want to know (ADR 0010). Names that the API doesn't describe have their meaning instead. */
  docs?(graph: ApiGraph, version: string, meanings?: readonly Meaning[]): ApiDocs;
  /** How large the API is as tools of an AI agent; undefined if that takes too long to find out. */
  tools?(graph: ApiGraph, version: string): ApiTools | undefined;
  /**
   * Concept nodes that the type tree can't express structurally (GraphQL `Operation`
   * = a root type's field, `Deprecation` = `@deprecated`). Dispatched after the walk,
   * before `end`, only when some rule visits a concept.
   */
  concepts?(graph: ApiGraph, version: string): Iterable<ConceptNode>;
  /** Resolve a named definition (a GraphQL type name, an OpenAPI component) for rules (ADR 0009). */
  resolveName?(graph: ApiGraph, name: string): Target | undefined;
}
