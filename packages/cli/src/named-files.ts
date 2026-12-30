/** Files that are named on the command line, and the APIs of the project that they belong to. A path can be written in several ways. */
import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveUri, type ApiSpec, type ProjectConfig } from "@apiward/engine";
import { expandGlobs } from "./project.ts";

/** The address of a folder, for what is relative to it. */
export const folderUri = (path: string): string => pathToFileURL(path).href.replace(/\/?$/, "/");

/** The same for each way to write a path, also with links and where upper and lower case don't matter. */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** The same for each way to write the folder. Unlike `realPath`, a link to a file stays a file of its own. */
const placeOf = (path: string): string => join(realPath(dirname(path)), basename(path));

/** Undefined for what isn't a file here, such as the address of another computer. */
export function pathOf(uri: string): string | undefined {
  // A config has paths as they are, so a `%` can be part of the name
  const literal = () =>
    uri.replace(/(?:%[\da-f]{2})+|%/gi, (codes) => {
      try {
        decodeURIComponent(codes);
        return codes.replace(/%(?=2f|5c)/gi, "%25");
      } catch {
        return codes.replaceAll("%", "%25");
      }
    });
  for (const address of [() => uri, literal]) {
    try {
      return fileURLToPath(address());
    } catch {
      // Not in this form
    }
  }
  return undefined;
}

/** The APIs that files belong to. Files that aren't of the project are APIs of their own, in `others`. */
export async function apisOf(config: ProjectConfig, files: readonly string[]): Promise<{ config: ProjectConfig; others: ReadonlySet<string> }> {
  const cwd = process.cwd();
  const owned = await Promise.all(
    config.apis.map(async (api) => {
      const uris = [...(api.entry !== undefined ? [api.entry] : []), ...(api.files !== undefined ? await expandGlobs(config.root, api.files) : [])];
      const paths = uris.flatMap((uri) => pathOf(uri) ?? []);
      return { api, paths: new Set(paths), places: new Set(paths.map(placeOf)), real: new Set(paths.map(realPath)) };
    }),
  );
  const apis = new Map<string, ProjectConfig["apis"][number]>();
  const others = new Set<string>();
  for (const f of files) {
    const path = resolve(cwd, f);
    // One API can have a link to the file of another
    const real = realPath(path);
    const known = [owned.filter((o) => o.paths.has(path)), owned.filter((o) => o.places.has(placeOf(path))), owned.filter((o) => o.places.has(real)), owned.filter((o) => o.real.has(real))].find((found) => found.length > 0) ?? [];
    for (const { api } of known) apis.set(api.id, api);
    if (known.length > 0) continue;
    let id = relative(cwd, path).split(sep).join("/") || f;
    while (config.apis.some((a) => a.id === id)) id = `./${id}`;
    others.add(id);
    apis.set(id, { id, entry: pathToFileURL(path).href, status: "active", baseline: resolveUri(config.root, `.apiward/baselines/${id.replace(/[^\w.-]+/g, "_")}.json`), generated: false });
  }
  return { config: { ...config, apis: [...apis.values()] }, others };
}

/** The addresses that the file of a waiver can have in these APIs: folders behind links and special characters can be written in several ways. */
export function spellingsOf(uri: string, apis: readonly ApiSpec[]): string[] {
  const path = pathOf(uri);
  if (path === undefined) return [uri];
  const place = placeOf(path);
  const near = apis.flatMap((a) => {
    const entry = a.entry === undefined ? undefined : pathOf(a.entry);
    if (entry === undefined) return [];
    const spelled = join(dirname(entry), relative(realPath(dirname(entry)), place));
    // Above a link is another folder
    return placeOf(spelled) === place ? [spelled] : [];
  });
  return [...new Set([uri, ...[place, ...near].map((p) => pathToFileURL(p).href)])];
}
