import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { HostError, type Host } from "@apiward/engine";

/** Host for Node (and Bun/Deno's Node compatibility): reads file:// URIs from disk. */
export class NodeHost implements Host {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private readonly seen: ((uri: string, bytes: Uint8Array | undefined) => void) | undefined;

  /** `seen` gets the bytes of each file that is read, and undefined for one that isn't there. */
  constructor(seen?: (uri: string, bytes: Uint8Array | undefined) => void) {
    this.seen = seen;
  }

  async readText(uri: string): Promise<string> {
    if (!uri.startsWith("file:")) throw new HostError("denied", uri, `only local files can be read: ${uri}`);
    let bytes: Uint8Array;
    try {
      bytes = await readFile(fileURLToPath(uri));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
        this.seen?.(uri, undefined);
        throw new HostError("not-found", uri);
      }
      if (code === "EACCES" || code === "EPERM") throw new HostError("denied", uri, `permission denied: ${uri}`);
      throw new HostError("io", uri, `could not read ${uri}: ${String(err)}`);
    }
    this.seen?.(uri, bytes);
    try {
      return this.decoder.decode(bytes);
    } catch {
      throw new HostError("io", uri, "file is not valid UTF-8");
    }
  }
}
