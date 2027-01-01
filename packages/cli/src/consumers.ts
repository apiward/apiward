/** What the clients in `consumers:` need of an API, and a change takes away. */
import { fileURLToPath } from "node:url";
import { check, diffApis, onlyChanges, resolveUri, type ApiConfig, type ApiGraph, type DiffResult, type FormatPack, type Host } from "@apiward/engine";
import type { ApiDiff } from "./diff.ts";
import { displayPath, expandGlobs } from "./project.ts";

interface Versions {
  readonly pack: FormatPack;
  readonly host: Host;
  readonly before: ApiGraph;
  readonly after: ApiGraph;
  readonly options: { readonly root: string; readonly today: string; readonly trace: boolean };
}
/** Or why nothing can be said. */
type Found = { readonly problem: string } | { readonly result: DiffResult; readonly mistake?: string };

/** Each client has a small description with what it uses, or its own queries. */
export async function diffConsumers(api: ApiConfig, versions: Versions): Promise<ApiDiff[]> {
  const out: ApiDiff[] = [];
  for (const [consumer, file] of Object.entries(api.consumers ?? {})) {
    const found = await compare(file, versions);
    const about = { api: api.id, consumer, file };
    if ("problem" in found) out.push({ ...about, note: `${file} can't be compared: ${found.problem}`, failed: true });
    else {
      const { beforeVersion: _, afterVersion: __, ...result } = onlyChanges(found.result, (c) => c.class !== "safe");
      out.push({ ...about, result, ...(found.mistake !== undefined ? { mistake: found.mistake } : {}) });
    }
  }
  return out;
}

async function compare(path: string, versions: Versions): Promise<Found> {
  const { pack, host, options } = versions;
  const named = resolveUri(options.root, path);
  // A file can have brackets in its name
  const isGlob = /[*?]/.test(path) || (/[[{]/.test(path) && !(await host.readText(named).then(() => true, () => false)));
  const uris = isGlob ? await expandGlobs(options.root, [path]) : [named];
  const [uri] = uris;
  if (uri === undefined) return { problem: "no file is there" };
  if (pack.queries !== undefined) {
    const files: { uri: string; text: string }[] = [];
    for (const u of uris) {
      try {
        files.push({ uri: u, text: await host.readText(u) });
      } catch {
        return { problem: `${nameOf(u, options.root)} can't be read` };
      }
    }
    if (files.every((f) => /\.json$/i.test(f.uri) || pack.fileRole?.(f.text) === "other")) return compareQueries(pack.queries, files, versions);
  }
  return uris.length === 1 ? compareDescription(uri, versions) : { problem: "these files aren't all queries; for a description, name its one file" };
}

const nameOf = (uri: string, root: string) => displayPath(uri, fileURLToPath(root));

/** The changes of the API that its queries notice. */
function compareQueries(queriesIn: NonNullable<FormatPack["queries"]>, files: readonly { readonly uri: string; readonly text: string }[], { pack, before, after, options }: Versions): Found {
  const client = queriesIn(before, files);
  const say = ({ uri, message }: { readonly uri: string; readonly message: string }) => `${message} (${nameOf(uri, options.root)})`;
  const [problem] = client.problems;
  if (problem !== undefined) return { problem: say(problem) };
  const result = diffApis(before, after, pack, { ...options, client });
  if (result.toolErrors[0] !== undefined) return { problem: result.toolErrors[0] };
  const [mistake] = client.mistakes;
  return { result: { ...result, unmet: client.mistakes.length }, ...(mistake !== undefined ? { mistake: say(mistake) } : {}) };
}

/**
 * The description is compared with the API after the change, and what the API didn't fulfil before either doesn't count.
 * So what a client left out, such as the security, isn't reported.
 */
async function compareDescription(uri: string, { pack, host, before, after, options }: Versions): Promise<Found> {
  // What a mistake in it hides, such as a $ref that leads nowhere, would seem to fit
  const { apis, issues } = await check([{ id: "client", format: pack.id, entry: uri }], { host, packs: [pack] });
  const mistake = issues.find((i) => i.severity === "error" && i.suppressed === undefined);
  const unread = apis[0]?.toolErrors[0];
  if (unread !== undefined) return { problem: unread };
  if (mistake !== undefined) return { problem: `${mistake.message} (${nameOf(mistake.location.uri, options.root)}:${mistake.location.range.start.line})` };
  const result = diffApis(await pack.assemble(uri, host), after, pack, { ...options, known: before });
  return result.toolErrors[0] !== undefined ? { problem: result.toolErrors[0] } : { result };
}
