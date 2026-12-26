import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { download } from "../download.ts";

/** Answers with these statuses, one after the other; 0 closes the connection. */
async function serve<T>(statuses: readonly number[], use: (url: string) => Promise<T>): Promise<{ result: T; asked: number }> {
  let asked = 0;
  const server = createServer((_, res) => {
    const status = statuses[asked++] ?? 500;
    if (status === 0) res.destroy();
    else res.writeHead(status).end("text");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return { result: await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`), asked };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

describe("download", () => {
  it("asks again after a server error or a lost connection", async () => {
    const { result, asked } = await serve([503, 0, 200], (url) => download(url, [1, 1, 1]));
    assert.equal("data" in result && new TextDecoder().decode(result.data), "text");
    assert.equal(asked, 3);
  });

  it("gives up after the last pause, and at once if the file isn't there", async () => {
    const down = await serve([503, 503, 503], (url) => download(url, [1]));
    assert.match("error" in down.result ? down.result.error : "", /^HTTP 503 for http/);
    assert.equal(down.asked, 2);
    const gone = await serve([404, 200], (url) => download(url, [1]));
    assert.match("error" in gone.result ? gone.result.error : "", /^HTTP 404 for http/);
    assert.equal(gone.asked, 1);
  });
});
