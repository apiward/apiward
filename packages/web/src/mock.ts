/** The mocks and the documentation of what was checked. */
import { loadDictionary, meaningsFor, type FormatPack } from "@apiward/engine";
import { openSession, type Session, type SessionApi } from "@apiward/docs";
import { hostFor, pathOf, uriOf, type RunInput, type RunOutput } from "./run.ts";

export async function prepareMocks(...of: Parameters<typeof loadApis>): Promise<Session> {
  return openSession(await loadApis(...of), pathOf);
}

/** What the check has already loaded isn't fetched again. */
export async function loadApis(input: RunInput, { apis, fetched, dictionary: path }: Pick<RunOutput, "apis" | "fetched" | "dictionary">, packs: readonly FormatPack[]): Promise<SessionApi[]> {
  const { host } = hostFor({ ...input, fetch: async (url) => {
    const text = fetched[url];
    if (text === undefined) throw new Error("not loaded"); // the check has said why
    return { ok: true, status: 200, text: async () => text };
  } });
  const written = path === undefined ? undefined : input.files[path];
  const dictionary = written === undefined || path === undefined ? undefined : loadDictionary(written, uriOf(path)).dictionary;
  const out: SessionApi[] = [];
  for (const { id, format, entry } of apis) {
    const pack = packs.find((p) => p.id === format);
    if (pack?.mock === undefined || entry === undefined) continue;
    const graph = await pack.assemble(input.url === undefined ? uriOf(entry) : entry, host);
    const version = pack.version(graph);
    const meanings = dictionary === undefined || version === undefined ? [] : meaningsFor(dictionary, pack.names?.(graph, version).names ?? []);
    out.push({ id, pack, graph, ...(meanings.length > 0 ? { meanings } : {}) });
  }
  return out;
}
