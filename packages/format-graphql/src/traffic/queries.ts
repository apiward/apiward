/** What the queries of a client use of a schema, without a recording: nobody knows the values of their variables here. */
import type { ApiGraph, ClientQueries, Observed, RawChange } from "@apiward/engine";
import { isNonNull } from "../model.ts";
import { parseQuery, TooDeep, type Fragment, type QueryDocument } from "../syntax/query.ts";
import { Budget, TooLong } from "./budget.ts";
import { clipped } from "./names.ts";
import { checkRequest, isRecord, parsed } from "./request.ts";
import { Schema } from "./schema.ts";
import { GraphqlUsage, noteAll } from "./usage.ts";

/** The texts in a manifest of persisted queries: Apollo's has a list of `operations` with a `body`, and Relay's has a text for each ID. */
function bodiesOf(text: string): readonly string[] | undefined {
  const read = parsed(text)?.value;
  if (!isRecord(read)) return undefined;
  const list: unknown[] = Array.isArray(read["operations"]) ? read["operations"].map((o: unknown) => (isRecord(o) ? o["body"] : undefined)) : Object.values(read);
  return list.length > 0 && list.every((body) => typeof body === "string") ? list : undefined;
}

export function queriesOf(graph: ApiGraph, files: readonly { readonly uri: string; readonly text: string }[]): ClientQueries {
  const schema = new Schema(graph);
  const problems: { uri: string; message: string }[] = [];
  const mistakes = new Map<string, { uri: string; message: string }>();
  const documents: { readonly uri: string; readonly document: QueryDocument }[] = [];
  /** Files with queries share their fragments. In a manifest, each query has its own. */
  const shared = new Map<string, Fragment>();
  let characters = 0;
  for (const { uri, text } of files) {
    const bodies = /\.json$/i.test(uri) ? bodiesOf(text) : undefined;
    if (bodies === undefined && /\.json$/i.test(uri)) problems.push({ uri, message: "it isn't a manifest of persisted queries" });
    else for (const body of bodies ?? [text]) {
      characters += body.length;
      let document: ReturnType<typeof parseQuery>;
      try {
        document = parseQuery(body);
      } catch (err) {
        if (!(err instanceof TooDeep)) throw err;
        problems.push({ uri, message: "a query is nested too deeply" });
        continue;
      }
      if ("wrongAt" in document) {
        problems.push({ uri, message: `it isn't valid GraphQL from line ${body.slice(0, document.wrongAt).split(/\r\n|\n|\r/).length}${bodies === undefined ? "" : " of a query"} on` });
        continue;
      }
      if (document.ambiguous) problems.push({ uri, message: "two fragments have the same name" });
      if (bodies !== undefined) documents.push({ uri, document });
      else {
        for (const [name, fragment] of document.fragments) {
          if (shared.has(name)) problems.push({ uri, message: `the fragment "${clipped(name)}" is in two files` });
          shared.set(name, fragment);
        }
        documents.push({ uri, document: { ...document, fragments: shared } });
      }
    }
  }
  const all = documents.flatMap(({ uri, document }) => document.operations.map((operation) => ({ uri, document, operation })));
  if (all.length === 0 && problems.length === 0) problems.push({ uri: files[0]?.uri ?? "", message: "there is no query in it" });

  const certain = new GraphqlUsage(schema, []);
  const perhaps = new GraphqlUsage(schema, []);
  const sentTypes = new Set<string>();
  const maybe = new Set<string>();
  const budget = new Budget();
  try {
    for (const { uri, document, operation } of all) {
      budget.start(Math.ceil(characters / all.length));
      const uses = new Set<string>();
      const sent = Object.fromEntries(operation.variables.filter((v) => isNonNull(v.type)).map((v) => [v.name, true]));
      const note = (subject: string) => void uses.add(subject);
      const { deviations } = checkRequest(schema, budget, { document, operation, variables: undefined }, { add: note, lacks: note, perhaps: (subject) => void maybe.add(subject), sent });
      for (const v of operation.variables) sentTypes.add(schema.named(v.type));
      for (const { what } of deviations) mistakes.set(what, { uri, message: what });
      certain.count(uses);
    }
    noteAll(schema, budget, sentTypes, maybe);
    perhaps.count(maybe);
  } catch (err) {
    if (!(err instanceof TooLong)) throw err;
    problems.push({ uri: files[0]?.uri ?? "", message: "the queries take too long to compare" });
  }
  const isSeen = (o: Observed | undefined) => o !== undefined && o.count > 0;
  return {
    problems,
    mistakes: [...mistakes.values()],
    uses: (change: RawChange) => (isSeen(certain.observed(change)) ? "yes" : isSeen(perhaps.observed(change)) ? "maybe" : "no"),
  };
}
