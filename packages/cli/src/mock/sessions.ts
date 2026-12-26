/** The paths of `apiward mock --state` itself, in OpenAPI 3.1: which sessions there are, and to make it forget them. */
import { MOCK_CODES, problem, type MockHead, type Sessions } from "@apiward/mock";
import type { MockAnswer } from "@apiward/engine";
import { body, integer, list, object, problemResponses, problems, problemWith, ref, string, withExamples, type Json } from "../description.ts";
import { decoded } from "../docs-page.ts";

const AT = "/__sessions";
const MOST_SESSIONS = 1000;
const SESSION_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

export const isAboutSessions = (path: string): boolean => path === AT || path.startsWith(`${AT}/`);

export function answerAboutSessions(sessions: Sessions, { method, path }: MockHead): MockAnswer {
  const name = path === AT ? undefined : decoded(path.slice(AT.length + 1));
  if (method === "DELETE") {
    // A typo must not look as if the session were empty now
    if (name !== undefined && !SESSION_NAME.test(name)) return problem(400, "INVALID_NAME", "Not the name of a session", "a name has 1 to 64 letters, digits, dots, dashes and underscores, such as test-1");
    sessions.reset(name);
    return { status: 204, headers: {}, body: "" };
  }
  if (name === undefined && (method === "GET" || method === "HEAD")) return { status: 200, headers: { "content-type": "application/json" }, body: `${JSON.stringify({ sessions: sessions.list() }, null, 2)}\n` };
  const allow = name === undefined ? "GET, HEAD, DELETE" : "DELETE";
  return problem(405, "METHOD_NOT_ALLOWED", "Method not allowed", `${name === undefined ? AT : `${AT}/<name>`} takes ${allow}`, { allow });
}

const { INVALID_NAME, LOCAL_ONLY } = MOCK_CODES;

export function describeSessions(version: string): Json {
  const name = { name: "name", in: "path", required: true, description: "Name of the session", schema: ref("SessionName"), example: "test-1" };
  return {
    openapi: "3.1.0",
    info: {
      title: "Sessions of an Apiward mock",
      version,
      description: "What `apiward mock --state` remembers. The APIs that it mocks are described elsewhere: by their own descriptions.",
      license: { name: "Apache-2.0", identifier: "Apache-2.0" },
      contact: { name: "Apiward", url: "https://github.com/rahuljhs/apiward" },
    },
    servers: [{ url: "/", description: "This mock" }],
    tags: [{ name: "Sessions", description: "See and forget what the mock remembers" }],
    paths: {
      [AT]: {
        get: { security: [], operationId: "listSessions", tags: ["Sessions"], summary: "List the sessions", description: "All sessions that have been used, by name. It doesn't say what is in them.", responses: { "200": { description: "The sessions", content: body("SessionList") }, ...problems("403") } },
        delete: { security: [], operationId: "resetSessions", tags: ["Sessions"], summary: "Forget all sessions", description: "All APIs of this mock start again with nothing. This can't be undone.", responses: { "204": { description: "The mock remembers nothing" }, ...problems("403") } },
      },
      [`${AT}/{name}`]: {
        delete: { security: [], operationId: "resetSession", tags: ["Sessions"], summary: "Forget one session", description: "The session starts again with nothing. It is no mistake if there is none with this name. This can't be undone.", parameters: [name], responses: { "204": { description: "The mock remembers nothing of this session" }, ...problems("400", "403") } },
      },
    },
    components: {
      schemas: withExamples(
        {
          SessionName: string("Letters, digits, dots, dashes and underscores", { minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9_.-]+$" }),
          Session: object({ name: ref("SessionName"), resources: integer("How many resources it has, of all APIs together") }, [], "What one client or test has made"),
          SessionList: object({ sessions: { ...list(ref("Session"), "The sessions, by name"), maxItems: MOST_SESSIONS } }, [], "All sessions"),
          Problem: problemWith({ INVALID_NAME, LOCAL_ONLY }),
        },
        {
          Session: { name: "test-1", resources: 3 },
          SessionList: { sessions: [{ name: "test-1", resources: 3 }] },
          Problem: { title: "Not allowed", status: 403, code: "LOCAL_ONLY", detail: "this mock only answers to localhost; --host makes it answer to other names" },
        },
      ),
      responses: problemResponses({ "400": "This can't be the name of a session", "403": "The mock only answers to localhost, unless `--host` says otherwise" }),
    },
  };
}
