import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isHealthy, targets } from "../src/health.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "apiward-health-"));
after(() => rmSync(temp, { recursive: true, force: true }));
const SPEC = fileURLToPath(new URL("../../../contracts/mocks.json", import.meta.url));

describe("the health check of the image", () => {
  /** As Linux shows processes, with the sockets where they listen. */
  const proc = (...processes: { line: string; sockets?: string[]; sockets6?: string[] }[]) => {
    const dir = mkdtempSync(join(temp, "proc-"));
    for (const [i, { line, sockets = [], sockets6 = [] }] of processes.entries()) {
      const folder = join(dir, String(i + 1));
      mkdirSync(join(folder, "fd"), { recursive: true });
      mkdirSync(join(folder, "net"));
      writeFileSync(join(folder, "cmdline"), `${line.split(" ").join("\0")}\0`);
      const table = (list: string[], from: number) => ["  sl  local_address rem_address   st", ...list.map((s, n) => `   ${n}: ${s} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 ${from + n} 1 0`), "   9: 0100007F:1F90 0100007F:9999 01 0:0 0:0 0 1000 0 100 1"].join("\n");
      writeFileSync(join(folder, "net/tcp"), table([...sockets, "00000000:0016"], 100));
      writeFileSync(join(folder, "net/tcp6"), table(sockets6, 200));
      for (const n of [...sockets.map((_, k) => 100 + k), ...sockets6.map((_, k) => 200 + k)]) symlinkSync(`socket:[${n}]`, join(folder, "fd", String(n)));
    }
    mkdirSync(join(dir, "sys"));
    const found = targets(dir);
    return typeof found === "string" ? found : found.map((t) => `${t.host} ${t.port} ${t.path ?? "-"}`).join();
  };
  const NODE = "node /usr/local/bin/apiward";

  it("asks the server that runs, where it listens", { skip: process.platform === "win32" }, () => {
    const at = (line: string, socket = "00000000:1F90") => proc({ line: `${NODE} ${line}`, sockets: [socket] });
    assert.equal(at("serve --host 0.0.0.0"), "127.0.0.1 8080 /health");
    assert.equal(at("serve --port 0", "0100007F:A115"), "127.0.0.1 41237 /health");
    assert.equal(at("--config mock serve", "0200000A:1F90"), "10.0.0.2 8080 /health");
    assert.equal(at("mock --host 0.0.0.0 serve", "00000000:0FAA"), "127.0.0.1 4010 -");
    assert.equal(at("mock --uploads=/mocks", "00000000:0FAA"), "127.0.0.1 4010 /health");
    assert.equal(at("verify --proxy http://api", "00000000:0FB4"), "127.0.0.1 4020 -");
    for (const line of ["verify traffic.har", "check openapi.yaml", "--version"]) assert.equal(proc({ line: `${NODE} ${line}` }), "", line);
    assert.equal(proc({ line: `${NODE} serve --host ::`, sockets6: ["0".repeat(32) + ":1F90"] }), "127.0.0.1 8080 /health");
    assert.equal(proc({ line: `${NODE} serve --host ::1`, sockets6: ["00000000000000000000000001000000:1F90"] }), "0000:0000:0000:0000:0000:0000:0000:0001 8080 /health");
    // Below a script, and with processes of its own
    assert.equal(proc({ line: "/bin/sh /entrypoint.sh" }, { line: `/sbin/docker-init -- apiward serve` }, { line: `/usr/bin/${NODE} serve`, sockets: ["00000000:2328"] }, { line: "/usr/bin/node /opt/apiward/cli/src/serve/worker.js" }), "127.0.0.1 9000 /health");
    assert.equal(proc({ line: "/bin/sh /entrypoint.sh" }), "no Apiward runs here");
    assert.equal(proc({ line: `${NODE} serve` }), "the server doesn't listen yet");
  });

  it("needs a good answer from a service, and only a connection from a mock", async () => {
    const server = createServer((_, res) => void res.writeHead(500).end());
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const target = { host: "127.0.0.1", port };
    assert.deepEqual([await isHealthy(target), await isHealthy({ ...target, path: "/health" })], [true, false]);
    await new Promise((done) => (server.close(done), server.closeAllConnections()));
    assert.deepEqual([await isHealthy(target), await isHealthy({ ...target, path: "/health" })], [false, false]);
  });

  it("asks also at ports that browsers refuse, and never through a proxy", async (t) => {
    const server = createServer((_, res) => void res.end());
    const listens = await new Promise<boolean>((done) => server.once("error", () => done(false)).listen(6000, "127.0.0.1", () => done(true)));
    if (!listens) return t.skip("port 6000 is in use");
    try {
      const code = `import { isHealthy } from ${JSON.stringify(new URL("../src/health.ts", import.meta.url).href)}; console.log(await isHealthy({ host: "127.0.0.1", port: 6000, path: "/health" })); process.exit();`;
      const proc = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: "http://127.0.0.1:1", NO_PROXY: "" } });
      let out = "";
      proc.stdout.on("data", (d) => (out += String(d)));
      await new Promise((done) => proc.once("close", done));
      assert.equal(out.trim(), "true");
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});

describe("APIWARD_PORT", () => {
  const COMMANDS = [["serve"], ["mock", SPEC], ["verify", "--proxy", "http://127.0.0.1:1", "--spec", SPEC]];
  const started = (args: readonly string[], env: Record<string, string>) =>
    new Promise<string>((done, fail) => {
      const proc = spawn(process.execPath, [MAIN, ...args], { env: { ...process.env, ...env } });
      let out = "";
      const look = (d: Buffer) => {
        out += String(d);
        const port = /on http:\/\/127\.0\.0\.1:(\d+)/.exec(out)?.[1];
        if (port !== undefined) (proc.kill(), done(port));
      };
      proc.stdout.on("data", look);
      proc.stderr.on("data", look);
      proc.once("exit", () => fail(new Error(out)));
    });

  it("is the port of every server, unless there is --port", async () => {
    const used = createServer();
    await new Promise<void>((done) => used.listen(0, "127.0.0.1", done));
    const taken = String((used.address() as AddressInfo).port);
    try {
      await Promise.all(COMMANDS.map(async (args) => {
      assert.notEqual(await started(args, { APIWARD_PORT: "0" }), "0");
      assert.notEqual(await started([...args, "--port", "0"], { APIWARD_PORT: taken }), taken);
      const run = (port: string) => spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8", env: { ...process.env, APIWARD_PORT: port }, timeout: 20_000 });
      assert.match(run(taken).stderr, /is in use; choose another one with --port or APIWARD_PORT/);
      assert.notEqual(await started(args, { APIWARD_PORT: "tcp://10.0.0.12:8080" }).catch((err: Error) => (/is in use/.test(err.message) ? "in use" : Promise.reject(err))), "", "what Kubernetes sets for a service with our name");
      const wrong = run("http");
      assert.deepEqual([wrong.status, wrong.stderr.includes("APIWARD_PORT must be a whole number from 0 to 65535")], [3, true], wrong.stderr);
      }));
    } finally {
      used.close();
    }
  });

  it("means nothing to other commands", () => {
    assert.equal(spawnSync(process.execPath, [MAIN, "check", SPEC, "--no-recommended"], { encoding: "utf8", env: { ...process.env, APIWARD_PORT: "http" } }).status, 0);
  });
});
