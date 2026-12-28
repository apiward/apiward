import assert from "node:assert/strict";

/** Milliseconds that this thread has used the processor. Unlike the time on a clock, it doesn't count waiting for the tests that run beside it. */
export const cpuTime = (): number => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/** GitHub's machines take about 5 times as long as a developer's computer, and up to twice as long in one run as in another. */
const ROOM = 5;

/**
 * Fails if `ms` (of `cpuTime`) is more than `most`, which is for GitHub. Elsewhere only a part of it is allowed: a limit
 * without enough room for GitHub, or code that got slower, fails here and not later in somebody's pull request.
 * With `CI=1`, a slow computer has the whole limit.
 */
export function within(ms: number, most: number, what = ""): void {
  const inCi = (process.env["CI"] ?? "") !== "";
  const said = `${what === "" ? "" : `${what}: `}${ms.toFixed(0)} ms`;
  assert.ok(ms < most, `${said} of ${most}`);
  assert.ok(inCi || ms < most / ROOM, `${said}. The limit of ${most} is for GitHub, which needs about 5 times as long: make it faster, or allow more than ${Math.ceil(ms * 10)}`);
}
