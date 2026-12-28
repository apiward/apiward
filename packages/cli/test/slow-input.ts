/** For the tests with hostile input, `slow-input-*.test.ts`. They are several files, so that they run at the same time. */
import { cpuTime, within } from "../../engine/test/cpu-time.ts";

export { cpuTime, within };

/** Text built to make regular expressions backtrack. Each is read in about the time it takes to read it (code scanning alerts). */
export const MB = 1_000_000;
export const quick = <T>(what: string, run: () => T, most = 3000): T => {
  const start = cpuTime();
  const result = run();
  const ms = cpuTime() - start;
  within(ms, most, what);
  return result;
};
