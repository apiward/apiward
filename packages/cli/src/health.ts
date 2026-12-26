/**
 * The health check of the container image: whether the server that runs there answers. The Dockerfile calls it with the
 * command line of the container, so that it asks at the port of that server, whichever it is.
 */
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";
import { PORTS } from "./ports.ts";

export interface Target {
  readonly host: string;
  readonly port: number;
  /** Without one, it is enough that it takes connections: the paths of a mock and of a proxy belong to the API. */
  readonly path?: string;
}

/** Undefined for a command that is no server. `env` as in `main.ts`: the option counts first. */
export function targetOf(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Target | undefined {
  const option = (name: string) => {
    const at = args.findLastIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    return at === -1 ? undefined : (args[at] as string).includes("=") ? (args[at] as string).slice(name.length + 3) : args[at + 1];
  };
  const command = args.find((a): a is keyof typeof PORTS => Object.hasOwn(PORTS, a));
  if (command === undefined || (command === "verify" && option("proxy") === undefined)) return undefined;
  const port = Number(option("port") ?? (env["APIWARD_PORT"] || PORTS[command]));
  const given = option("host") ?? "127.0.0.1";
  // At all addresses: also at this one
  const host = given === "0.0.0.0" ? "127.0.0.1" : given === "::" ? "::1" : given;
  return { host, port, ...(command === "serve" || option("uploads") !== undefined ? { path: "/health" } : {}) };
}

export async function isHealthy({ host, port, path }: Target): Promise<boolean> {
  if (path !== undefined) return fetch(`http://${host.includes(":") ? `[${host}]` : host}:${port}${path}`, { signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false);
  return new Promise((done) => {
    const socket = connect({ host, port, timeout: 2500 });
    const end = (is: boolean) => {
      socket.destroy();
      done(is);
    };
    socket.once("connect", () => end(true)).once("error", () => end(false)).once("timeout", () => end(false));
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = targetOf(readFileSync("/proc/1/cmdline", "utf8").split("\0"), process.env);
  process.exitCode = target === undefined || (await isHealthy(target)) ? 0 : 1;
}
