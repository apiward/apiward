# Rules for APIs that AI agents use

If the operations of an API become the tools of an agent, other things matter than for people: names that a model can write, lists that end, and errors that say what to do next. `apiward:agents` checks them:

```console
$ npx apiward check
tasks.yaml
  tasks.yaml:16:5  info   This answers with a list, and has no `limit` parameter or `maxItems`  agents/list-has-limit
    Everything that an operation answers goes into the context of an agent. A list without a limit can fill it, which is slow and expensive, or fails.
    How to fix: Add a query parameter `limit` with a `maximum`, and a `default` for requests without it. If the list is always short, say so with `maxItems`.
  tasks.yaml:23:11  info   "filter[room]" has other characters than letters, digits and '_', and not every model can write such a name for an argument  agents/argument-has-simple-name
    The names of parameters and body fields become the names of a tool's arguments. Some models can't write one such as `filter[name]` or `order.key`, and then every call of the tool fails.
    How to fix: In a new API, use only letters, digits and '_', such as `filter_name`. A new name for an existing query parameter or field breaks clients, so turn this rule off there.
  tasks.yaml:35:5  warn   This creates something, and has no key such as a required `Idempotency-Key` header that makes it safe to repeat  agents/create-is-repeatable
    When an answer gets lost, an agent sends the request again. Without a key by which the API recognizes the second one, that makes two orders, or two payments.
    How to fix: Add a required header parameter `Idempotency-Key`, and answer a second request with the same key like the first one. Waive this where a second request does no harm.
  tasks.yaml:37:20  error  operationId "tasks.add one/now" can't be the name of a tool: it has other characters than letters, digits, '_' and '-'  agents/operation-id-is-tool-name
    Tools for AI agents take the operationId as the name of the tool. Most allow 1 to 64 letters, digits, '_' and '-', and refuse a tool with another name, or all tools of the API.
    How to fix: Use only letters, digits, '_' and '-', at most 64 of them, such as `addThing`. If generated clients already use the old name, their method is renamed too.
  tasks.yaml:55:11  info   This error has no machine-readable `code` or `type` that says what went wrong  agents/error-has-code
    An agent decides by the error what to do next: correct the request, wait, or ask. A text for people can change at any time, and a status such as 409 has several reasons.
    How to fix: Describe a property `code` with a fixed value for each reason, or a `type` as in RFC 9457 that isn't always `about:blank`. A required property with another name counts too, if it lists its values with `enum` or `const`.
  tasks.yaml:61:5  info   This request body doesn't refuse unknown fields  agents/body-refuses-unknown
    Agents sometimes make up a field, or misspell one. An API that ignores it answers as if all went well, and the agent never learns that a part of its request was lost.
    How to fix: Write `additionalProperties: false`, or `unevaluatedProperties: false` next to `allOf` from OpenAPI 3.1 on, and answer unknown fields with an error.
  tasks.yaml:72:20  warn   pattern uses a lookahead, which not every language has  apiward/pattern-portable
    Go and Rust have no lookaheads, lookbehinds or back references in regular expressions, so servers, generated clients and tools of AI agents in these languages refuse such a pattern, sometimes with the whole API. JSON Schema advises against them too.
    How to fix: Write it without. What must not match can go into `not: { pattern: … }`, and several conditions into a list of patterns under `allOf`. Or describe the condition in the `description`, and let the server check it.
  tasks.yaml:77:20  warn   pattern isn't a valid regular expression: Unterminated group  oas3.1/pattern-valid
    A pattern that isn't a regular expression can't be checked: servers, generated clients and mocks fail on it, or let every value through.
    How to fix: Correct the regular expression. It has to work in JavaScript (ECMA-262), so leave out what only other languages have, such as `(?i)` at the start.

✖ 1 error, 3 warnings, 4 info in 1 API
[exit code 1]
```

[More about APIs for agents](../../docs/agents.md). How much an agent has to read is in [another example](../tools-for-agents/README.md).
