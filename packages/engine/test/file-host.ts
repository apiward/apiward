/** Files of the disk, for the tests of packages that don't read any themselves. */
import { readFile } from "node:fs/promises";
import { HostError, type Host } from "../src/index.ts";

export const fileHost: Host = {
  async readText(uri) {
    try {
      return await readFile(new URL(uri), "utf8");
    } catch (err) {
      throw new HostError((err as NodeJS.ErrnoException).code === "ENOENT" ? "not-found" : "io", uri);
    }
  },
};
