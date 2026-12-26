import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isHealthy, targetOf } from "../src/health.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const SPEC = fileURLToPath(new URL("../../../contracts/mocks.json", import.meta.url));

describe("the health check of the image", () => {
  const at = (line: string, env = {}) => {
    const t = targetOf(["node", "/usr/local/bin/apiward", ...line.split(" "), ""], env);
    return t && `${t.host} ${t.port} ${t.path ?? "-"}`;
  };

  it("asks the server that runs, at its port", () => {
    assert.equal(at("serve --host 0.0.0.0"), "127.0.0.1 8080 /health");
    assert.equal(at("serve --host :: --port 9000"), "::1 9000 /health");
    assert.equal(at("serve --port=9000", { APIWARD_PORT: "1" }), "127.0.0.1 9000 /health");
    assert.equal(at("serve", { APIWARD_PORT: "9001" }), "127.0.0.1 9001 /health");
    assert.equal(at("serve", { APIWARD_PORT: "" }), "127.0.0.1 8080 /health");
    assert.equal(at("mock --host 0.0.0.0 openapi.yaml"), "127.0.0.1 4010 -");
    assert.equal(at("mock --uploads /mocks --host 10.0.0.1"), "10.0.0.1 4010 /health");
    assert.equal(at("verify --proxy http://api"), "127.0.0.1 4020 -");
    for (const line of ["verify traffic.har", "check openapi.yaml", "--version"]) assert.equal(at(line), undefined, line);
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
