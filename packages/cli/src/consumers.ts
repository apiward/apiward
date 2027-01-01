/** What the clients in `consumers:` need of an API, and a change takes away. */
import { fileURLToPath } from "node:url";
import { check, diffApis, onlyChanges, type ApiConfig, type ApiGraph, type FormatPack, type Host } from "@apiward/engine";
import type { ApiDiff } from "./diff.ts";
import { displayPath } from "./project.ts";

/**
 * Each client has a small description with what it uses. It is compared with the API after the change, and what the API
 * didn't fulfil before either doesn't count. So what a client left out, such as the security, isn't reported.
 */
export async function diffConsumers(api: ApiConfig, pack: FormatPack, host: Host, before: ApiGraph, after: ApiGraph, options: { readonly root: string; readonly today: string; readonly trace: boolean }): Promise<ApiDiff[]> {
  const out: ApiDiff[] = [];
  const root = fileURLToPath(options.root);
  for (const [consumer, uri] of Object.entries(api.consumers ?? {})) {
    const file = displayPath(uri, root);
    const about = { api: api.id, consumer, file };
    const say = (problem: string) => out.push({ ...about, note: `${file} can't be compared: ${problem}`, failed: true });
    // What a mistake in it hides, such as a $ref that leads nowhere, would seem to fit
    const { apis, issues } = await check([{ id: consumer, format: pack.id, entry: uri }], { host, packs: [pack] });
    const mistake = issues.find((i) => i.severity === "error" && i.suppressed === undefined);
    const unread = apis[0]?.toolErrors[0];
    if (unread !== undefined || mistake !== undefined) {
      say(unread ?? `${mistake?.message} (${displayPath(mistake?.location.uri ?? uri, root)}:${mistake?.location.range.start.line})`);
      continue;
    }
    const { beforeVersion: _, afterVersion: __, ...result } = diffApis(await pack.assemble(uri, host), after, pack, { ...options, known: before });
    if (result.toolErrors[0] !== undefined) say(result.toolErrors[0]);
    else out.push({ ...about, result: onlyChanges(result, (c) => c.class !== "safe") });
  }
  return out;
}
