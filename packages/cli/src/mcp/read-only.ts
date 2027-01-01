/** Node loads this before the command line (`--import`), for the tools of `apiward mcp`: they don't write files, and only read the project's. */
import { dirname } from "node:path";
import { onlyIn } from "../only-in.ts";
import { findConfig } from "../project.ts";
import { neverWriteLock } from "../runner.ts";

neverWriteLock();
// The config can be above the folder that the server was started for, and have shared files next to it
const config = findConfig(process.cwd());
onlyIn(config === undefined ? process.cwd() : dirname(config));
