/** What the clients in `consumers:` need of an API, and a change takes away. */
import { fileURLToPath } from "node:url";
import { diffApis, onlyChanges, type ApiConfig, type ApiGraph, type Change, type FormatPack, type Host } from "@apiward/engine";
import { pickPack, type ApiDiff } from "./diff.ts";
import { displayPath } from "./project.ts";

/**
 * Each client has a small description with what it uses. It is compared with the API before and after the change: what
 * only the second one finds held until now. So what a client left out, such as the security, isn't reported.
 */
export async function diffConsumers(api: ApiConfig, pack: FormatPack, host: Host, before: ApiGraph, after: ApiGraph, options: { readonly root: string; readonly today: string; readonly trace: boolean }): Promise<ApiDiff[]> {
  const out: ApiDiff[] = [];
  for (const [consumer, uri] of Object.entries(api.consumers ?? {})) {
    const file = displayPath(uri, fileURLToPath(options.root));
    const about = { api: api.id, consumer, file };
    const own = await pickPack([pack], host, undefined, uri);
    if (own === undefined) {
      out.push({ ...about, note: `${file} can't be read, or isn't ${pack.id === "graphql" ? "a GraphQL schema" : "an OpenAPI description"} like the API`, failed: true });
      continue;
    }
    const uses = await pack.assemble(uri, host);
    const was = diffApis(uses, before, pack, { root: options.root });
    const is = diffApis(uses, after, pack, options);
    const problem = was.toolErrors[0] ?? is.toolErrors[0];
    if (problem !== undefined) {
      out.push({ ...about, note: `can't be compared with ${file}: ${problem}`, failed: true });
      continue;
    }
    const known = new Set(was.changes.map(keyOf));
    const unmet = was.changes.filter((c) => c.class === "breaking" && c.kind !== "security-added").length;
    const { beforeVersion: _, afterVersion: __, ...result } = onlyChanges(is, (c) => c.class !== "safe" && !known.has(keyOf(c)));
    out.push({ ...about, result, ...(unmet > 0 ? { unmet } : {}) });
  }
  return out;
}

const keyOf = (c: Change) => JSON.stringify([c.kind, c.subject, c.message]);
