/**
 * The health check of the container image: whether the server that runs there answers. It finds the server among the
 * processes, and Linux says where that one listens, so it fits every command, port and address.
 */
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { Agent, get } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { FLAGS } from "./flags.ts";
import { PORTS } from "./ports.ts";

export interface Target {
  readonly host: string;
  readonly port: number;
  /** Without one, it is enough that it takes connections: the paths of a mock and of a proxy belong to the API. */
  readonly path?: string;
}

const TIMEOUT = 2500;

/** The servers that run, or why nothing answers. None: only commands run that are no servers, such as `check`. */
export function targets(proc = "/proc"): readonly Target[] | string {
  const found: Target[] = [];
  let runs = false;
  for (const pid of readdirSync(proc).filter((name) => /^\d+$/.test(name))) {
    const folder = join(proc, pid);
    const args = (tryTo(() => readFileSync(join(folder, "cmdline"), "utf8")) ?? "").split("\0").slice(0, -1);
    const at = args.slice(0, 10).findIndex((a) => /(?:^|\/)(?:apiward|cli\/src\/main\.[jt]s)$/.test(a));
    // A shell or an init has the command line in it too, but it is no node
    if (at < 1 || !/(?:^|\/)node$/.test(args[0] ?? "")) continue;
    runs = true;
    const path = pathOf(args.slice(at + 1));
    if (path === undefined) continue;
    const places = listening(folder);
    if (places.length === 0) return "the server doesn't listen yet";
    for (const place of places) found.push({ ...place, ...(path === "" ? {} : { path }) });
  }
  return runs ? found : "no Apiward runs here";
}

/** Where a server says how it is, "" if it has no such place, or undefined for a command that is no server. */
function pathOf(args: readonly string[]): string | undefined {
  const parsed = tryTo(() => parseArgs({ args: [...args], allowPositionals: true, options: FLAGS }));
  const command = parsed?.positionals[0];
  if (parsed === undefined || command === undefined || !Object.hasOwn(PORTS, command) || (command === "verify" && parsed.values.proxy === undefined)) return undefined;
  return command === "serve" || (command === "mock" && parsed.values.uploads !== undefined) ? "/health" : "";
}

/** The sockets of a process that wait for connections. */
function listening(folder: string): { readonly host: string; readonly port: number }[] {
  const own = new Set((tryTo(() => readdirSync(join(folder, "fd"))) ?? []).flatMap((fd) => /^socket:\[(\d+)\]$/.exec(tryTo(() => readlinkSync(join(folder, "fd", fd))) ?? "")?.[1] ?? []));
  return ["tcp", "tcp6"].flatMap((name) =>
    (tryTo(() => readFileSync(join(folder, "net", name), "utf8")) ?? "").split("\n").slice(1).flatMap((line) => {
      const [, local = "", , state, , , , , , inode = ""] = line.trim().split(/\s+/);
      const [address = "", port = ""] = local.split(":");
      return state === "0A" && own.has(inode) ? [{ host: hostOf(address), port: Number.parseInt(port, 16) }] : [];
    }),
  );
}

/** Linux writes addresses as numbers of four bytes, with the last byte first. */
function hostOf(hex: string): string {
  // At all addresses, so also at this one. A server at `::` takes IPv4 too, and IPv6 can be turned off
  if (/^0+$/.test(hex)) return "127.0.0.1";
  const bytes = (hex.match(/.{8}/g) ?? []).flatMap((word) => (word.match(/../g) ?? []).reverse());
  if (bytes.length === 4) return bytes.map((b) => Number.parseInt(b, 16)).join(".");
  return (bytes.join("").match(/.{4}/g) ?? []).join(":");
}

function tryTo<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined; // Such as a process that has just ended
  }
}

export async function isHealthy({ host, port, path }: Target): Promise<boolean> {
  return new Promise((done) => {
    if (path === undefined) {
      const socket = connect({ host, port, timeout: TIMEOUT });
      const end = (is: boolean) => {
        socket.destroy();
        done(is);
      };
      socket.once("connect", () => end(true)).once("error", () => end(false)).once("timeout", () => end(false));
      return;
    }
    // Not `fetch`: it refuses some ports, and can go through a proxy. Neither does an agent of our own
    const request = get({ host, port, path, agent: new Agent(), headers: { host: `localhost:${port}` }, signal: AbortSignal.timeout(TIMEOUT) }, (res) => {
      res.resume();
      done(res.statusCode === 200);
    });
    request.once("error", () => done(false));
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = targets();
  const ill = typeof found === "string" ? found : (await Promise.all(found.map(async (t) => ((await isHealthy(t)) ? "" : `nothing good from ${t.host}:${t.port}${t.path ?? ""}`)))).find((why) => why !== "");
  if (ill !== undefined) process.stderr.write(`${ill}\n`);
  process.exit(ill === undefined ? 0 : 1);
}
