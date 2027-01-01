# Mocks

`apiward mock` starts an HTTP server that answers as an OpenAPI description says. So a team can write a client before the real API exists, or test one without it. The mock uses the same checks as `apiward check`: what it accepts is what the contract allows.

```bash
npx apiward mock openapi.yaml
```

If you have no description at hand, take our example: `curl -o openapi.yaml https://raw.githubusercontent.com/apiward/apiward/main/examples/mock-and-docs/coffee-3.1.yaml`. Then ask the mock for something, from another terminal:

```bash
curl http://127.0.0.1:4010/v1/drinks/flat-white
curl 'http://127.0.0.1:4010/v1/drinks?limit=500'
```

The first request gets a drink. The second one breaks the contract, and gets the error that the contract has for that. The mock logs both, with the reason:

```
Apiward 0.62.2 mocks on http://127.0.0.1:4010
  openapi: http://127.0.0.1:4010/v1 (7 operations)
GET /v1/drinks/flat-white 200 6 ms
GET /v1/drinks 400 1 ms: 1 problem in the request for GET /drinks
  ✖ Query parameter "limit": must be <= 100  mock/parameter-valid
```

The addresses start with the path of the API's server, here `/v1`. Stop the mock with Ctrl-C.

| You want to | Read |
|---|---|
| Read the API in a browser, and try it there | [See it in a browser](#see-it-in-a-browser) |
| Get a certain answer, such as an error | [What it answers](#what-it-answers) |
| Know what the mock checks | [When something breaks the contract](#when-something-breaks-the-contract) |
| See what a client does without an answer | [Test retries](#test-retries) |
| Create something and find it again | [Flows: a mock that remembers](#flows-a-mock-that-remembers) |
| Mock all APIs of a project | [Several APIs](#several-apis) |
| Run one mock server for a team | [A service that takes descriptions](#a-service-that-takes-descriptions) |
| Look something up | [Options](#options), [What it doesn't do](#what-it-doesnt-do) |

It works for Swagger 2.0 and OpenAPI 3.0, 3.1 and 3.2.

- **When you save the description**, the mock uses the new one. If that has a mistake, the mock says so and keeps the last good one.
- **When it starts**, it names what it can't check: references and security schemes that lead nowhere, and patterns that aren't valid regular expressions.
- **A path with a `$ref` and more next to it** has the operations and parameters of both. [What is next to the `$ref` comes first](breaking-changes.md).
- **Some schemas and patterns take too long to check**, such as schemas that refer to each other in very many ways. The mock then stops checking. It refuses what it found to be wrong, and lets the rest through. The log says what wasn't checked.

## See it in a browser

```bash
npx apiward mock openapi.yaml --docs
```

With `--docs`, the server also has a page at http://127.0.0.1:4010/docs with [the documentation](embed.md) of all its APIs, and a menu to choose from. **Send** calls the running mock, so you see its real answers, and its log has the requests. Nothing is sent before you press it.

If your `.apiward.yaml` has [a data dictionary](dictionary.md#register-the-names), names without a description show their meaning from there. Who can open the page sees only the meanings of names that the APIs have.

The page is off unless you ask for it, and needs nothing from other sites. While it is on, an API can't have paths of its own below `/docs`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/docs-dark.png">
  <img src="images/docs-light.png" alt="The docs of an order API in the playground: the operation POST /orders, and next to it a request with the mock's answer">
</picture>

### Without installing anything

The [playground](https://apiward.github.io/apiward/playground/) has the same view. Open a description there and choose **Docs**, or choose **Open in Docs** in the editor to go to the operation at the cursor.

- **Try it** fills in a request to each operation, and a mock in your browser answers it.
- Each **Send** gives other data that fits the schema. Choose **Spec example** for the example in the description.
- If a mistake in the description prevents an answer, you see its line, and a fix if there is one.

Other programs can't call that mock; for those, use the command. The same view can be [in your own pages](embed.md).

## What it answers

The mock answers with the first `2xx` response of the operation:

1. With its first example, if there is one.
2. Otherwise with data made from the schema. The same request always gets the same answer. For other data, start the mock with another `--seed`.

### Ask for a certain answer

A client can ask for something else, with a header or in the query:

| Header | In the query | You get |
|---|---|---|
| `Prefer: code=404` | `?__code=404` | This response |
| `Prefer: example=empty` | `?__example=empty` | The example with this name |
| `Prefer: dynamic=true` | `?__dynamic=true` | Generated data, also when there is an example |
| `Prefer: dynamic=true, seed=2` | `?__dynamic=true&__seed=2` | Other generated data. The same number gives the same data |
| `Prefer: no-answer` | `?__no-answer=true` | [No answer](#test-retries) |

```bash
curl -H 'Prefer: code=404' http://127.0.0.1:4010/v1/drinks/flat-white
```

They can be combined: `Prefer: code=404, example=gone`. If you ask for an error (400 or higher), you get it whatever the request is like. The `Accept` header chooses the media type.

### Data that fits the request

Generated data takes over what the request says, where the schema of the answer allows it:

```
POST /orders      {"productId": "lamp", "count": 7}
201               {"id": "delta", "productId": "lamp", "count": 7}

GET /orders/42
200               {"id": 42, "productId": "cedar", "count": 86}
```

- Properties with the same name at the same level come from the body, also inside objects and lists.
- Properties with the name of a path parameter come from the path. The name has to be the same: `/orders/{orderId}` sets `orderId`, not `id`.
- In a list, items get the values of query parameters: `GET /orders?status=DONE` has orders with that `status`. The list can be the answer itself, or a property of it.

Examples stay as they are: those of a response, and those of the schema of a whole answer. An `example` of a part, such as a property or an item of a list, gives way to the request. Nothing is taken over into errors, or from bodies of more than 100,000 characters or 40 levels.

## When something breaks the contract

- **A request** that doesn't match gets [the contract's own error](#errors-in-the-contracts-own-format), or a problem if it has none. Path, query, header and cookie parameters are checked, and bodies in JSON, plain text and URL-encoded forms.
- **What the contract doesn't have**, such as a misspelled query parameter, is [in the log](#names-that-arent-in-the-contract).
- **Missing credentials** get the contract's own `401` or `403` response, or a problem if it has none. The mock can't know whether credentials are right, so any will do.
- **An example that doesn't match its schema** gets `500` with the reason. A wrong example would teach clients the wrong contract. `apiward check` finds these too (`examples-valid`).

### How long to wait

`Prefer: code=429` tests whether a client waits. If a `429` or `503` describes `Retry-After` and the body has the same thing as a number, such as `retryAfter`, `retry_after_seconds` or `error.retryAfterMs`, the generated body has the value of the header. An example or a `default` in the contract stays as it is.

### Errors in the contract's own format

If the operation documents a response for wrong requests, the mock answers with that one, so a client reads the same fields as with the real API. It takes the status of `--invalid-status` (default: 422), or else `400`, `422`, `4XX`, or a `default` that is next to a good response. The answer is an example or generated data, as always, and says what is wrong as far as its schema allows:

- `detail` and `message` get the text of the first problem, also in `error` and in the first of `errors`. A number in `status` gets the status.
- `issues` has all problems, if the schema allows other properties. Otherwise they are in the header `X-Mock-Issues`, as JSON. The header has at most 4,000 characters, so some can be missing.

```json
{ "code": "INVALID", "detail": "The body at /count: must be >= 1", "issues": [{ "ruleId": "mock/body-valid", "…": "…" }] }
```

So you can test whether a client or an agent corrects its request. If the operation documents no such response, or the mock can't make it, the answer is a list of the problems as `application/problem+json`. The log has them in any case, and none of it has values from the request.

### Names that aren't in the contract

OpenAPI allows query parameters that it doesn't describe, and properties of a body unless the schema has `additionalProperties: false`. Often they are typos, and the real API ignores them:

```
GET /orders 200 1 ms
  ⚠ Query parameter "stauts" isn't in the contract. Did you mean "status"?  mock/parameter-unknown
```

With `--strict`, the mock refuses such requests like any other that breaks the contract. Objects that describe no properties, or that allow any with `additionalProperties` or `patternProperties`, can have all names.

## Test retries

What does a client do when it gets no answer? If it sends the request again without the same `Idempotency-Key`, things are ordered or paid twice.

To test that, send a request with `Prefer: no-answer`. The mock checks it, and then closes the connection without an answer.

Agents and generated clients often can't set headers. For them, name the operation when you start the mock, by its `operationId` or its method and path:

```bash
npx apiward mock openapi.yaml --drop create_order:1 --drop "POST /payments:2"
```

The first request to create an order gets no answer, and neither do the first two payments. The next ones do. The log shows whether they came, and with which key:

```
POST /v1/orders no answer 6 ms, Idempotency-Key: 7f2c
POST /v1/orders 201 2 ms, Idempotency-Key: 7f2c
```

With [`--state`](#flows-a-mock-that-remembers), the mock also does what a service with such a key does: the second request makes nothing new.

- Without a number, it is one request.
- Requests that break the contract or have no credentials are refused as always, and don't count. Neither do those that ask for an error, or that the mock can't answer.
- The mock counts again from the start when you restart it, not when a file changes.
- Some HTTP clients and browsers send a request again by themselves.

## Flows: a mock that remembers

A mock normally forgets each request, so a `GET` doesn't find what a `POST` made. With `--state`, it does:

```bash
npx apiward mock openapi.yaml --state
```

```
POST /orders          201  {"id": "delta", "product": "lamp", "status": "OPEN"}
GET /orders/delta     200  {"id": "delta", "product": "lamp", "status": "OPEN"}
GET /orders           200  [{"id": "delta", "product": "lamp", "status": "OPEN"}]
PATCH /orders/delta   200  {"id": "delta", "product": "lamp", "status": "PAID"}
DELETE /orders/delta  204
GET /orders/delta     404
```

When it starts, it says which operations make something:

```
  Remembers, for each session apart:
    POST /orders makes /orders/{id}, and GET /orders lists them
```

It finds them in the contract:

1. **[Links](https://spec.openapis.org/oas/v3.1.1.html#link-object)** of a `POST` to an operation at the path of what it made, such as `parameters: { orderId: "$response.body#/id" }`.
2. **Paths**, if there is no such link: `POST /orders` makes what `GET /orders/{orderId}` shows. The answer has to have `orderId`, `order_id` or `id`, also in a wrapper such as `data`.
3. **`Location`**, if the answer has no id, but the contract has this header for it: the mock makes an id that fits the resource and its path, or takes that of the client, and puts the address into the header. That doesn't go for a `202`, whose `Location` is about the work to be done.
4. **`PUT`** makes a resource if the operation has a `201`, or if no `POST` has the id of one at this path in its answer.

If a value of a link isn't in the request or the answer, the resource isn't remembered, and the log says which value.

### What each request does

- **What isn't there** gets the contract's own `404`, or a problem if it has none. That goes for every id that the session didn't make.
- **`PUT`** replaces a resource. What it leaves out is gone, except what the client can't send (`readOnly`) and what the resource needs. **`PATCH`** changes what it has, and `null` removes something (JSON Merge Patch). If the contract wraps the resource, such as in `{ "data": { … } }`, the mock changes the part that the body is about.
- **`PATCH` with `application/json-patch+json`** ([RFC 6902](https://www.rfc-editor.org/rfc/rfc6902)) does all of its operations, or none. If one can't be done, such as a `test` that fails, the answer is `409`. If the patch is wrong itself, or the resource wouldn't fit the contract any more, it is `422`. So it is if the patch changes something `readOnly`, or has more than 1,000 operations or 100,000 characters that `copy` adds. The paths can start at the resource or at its wrapper.
- **The same `POST` again** makes another resource with an id of its own, also if the contract has an example. What the client sent takes the place of what the example has. If the client chose the id, it gets the contract's `409`, or the new resource replaces the old one.
- **The same `POST` with the same `Idempotency-Key`** gets the first answer again, with the header `Idempotent-Replayed: true`, and makes nothing. The contract has to describe the key: as a header or a query parameter, or in the body, such as `clientToken`. A request with a key that was used, but with another address or body, gets `422`. This goes for every `POST`, also if the mock doesn't remember what it makes. Together with `--drop`, this [tests retries](#test-retries): there must be one order, and not two.
- **These errors say why**, in the `detail` or `message` of the contract's own answer if its schema has one. An example that the contract has for its `404` or `409` is sent as it is. If the contract describes the error without a body, the reason comes as `application/problem+json`.
- **Lists** have what the session made: `GET /orders` starts empty, and then has each order at `/orders/{orderId}`, in the order they were made. The list can be the answer itself, or in an object such as `{ "items": […], "total": 2 }`. The mock doesn't filter, sort or page, and the log says so if a request asks for it: totals count all, and there is never a next page. A list has at most 1,000 resources.
- **Other operations** don't know what was made, such as `POST /orders/{orderId}/cancel`.
- Requests with `Prefer: code=…` or `example=…` get what they ask for, and nothing is remembered. `dynamic` and `seed` only choose how new data is made.

### Sessions

Tests that run at the same time each take a session, with a name of 1 to 64 letters, digits, `.`, `-` and `_`:

| Header | In the query | |
|---|---|---|
| `Prefer: session=test-1` | `?__session=test-1` | Only what this session made is there. Without a name, it is `default` |

The same requests in the same order get the same answers in each new session, ids included.

| Request | |
|---|---|
| `DELETE /__sessions/test-1` | Forget this session. It is no mistake if there is none |
| `DELETE /__sessions` | Forget all of them |
| `GET /__sessions` | Their names, and how many resources each has |

They are described in [`contracts/sessions.json`](../contracts/sessions.json). A session isn't a secret: whoever can reach the mock can use all of them.

Everything is in memory, and gone when the mock stops, but not when a description changes. A session can have 10,000 resources and 20 million characters; after that, a `POST` gets `507`. With more than 1,000 sessions or 100 million characters, the mock forgets the session that wasn't used for the longest time, and the log says so. `--state` doesn't work with `--uploads` yet.

## Several APIs

```bash
npx apiward mock                              # all OpenAPI APIs in .apiward.yaml
npx apiward mock orders-v2                    # one of them, by its name there
npx apiward mock orders.yaml billing.yaml     # two files, without a config
```

Each API is at the path of its servers: `https://api.example.com/v1` becomes `/v1`. If two APIs have the same path, both get their name in front: `/orders/v1` and `/billing/v1`. The addresses are shown when the mock starts.

Some descriptions, such as those of AWS, have paths that differ only after a `#` or `?`. The first operation whose contract the request fits answers. If it fits none, it is checked against the first one whose parameters are right, or else the first of all.

An API with `status: deprecated` in [`.apiward.yaml`](configuration.md) sends a `Deprecation` header, and `Sunset` if it has a `sunset` date. The date in `Deprecation` is always `@0` (1970), because the config doesn't say since when. APIs with `status: retired` are left out unless you name them.

## A service that takes descriptions

One mock server can serve a whole team, and take descriptions while it runs. Start it with a folder for them:

```bash
APIWARD_TOKEN=<secret> npx apiward mock --uploads ./mocks --host 0.0.0.0
```

Then upload a description, for example from a pipeline. The answer says where its mock is:

```bash
curl -T openapi.yaml -H "Authorization: Bearer $APIWARD_TOKEN" http://mocks.example.com:4010/mocks/orders
```

```json
{
  "name": "orders",
  "urls": ["http://mocks.example.com:4010/m/orders/v1"],
  "operations": 12,
  "problems": [],
  "updated": "2026-12-23T09:00:00.000Z",
  "expires": "2027-01-22T09:00:00.000Z"
}
```

A name has small letters, digits and dashes, and at most 63 of them. The first upload gets `201`, and later ones with the same name `200`.

| Request | What it does |
|---|---|
| `PUT /mocks/<name>` | Add a mock, or replace it. A description with a mistake gets `422` with the reason, and the old one stays |
| `GET /mocks`, `GET /mocks/<name>` | What is there |
| `DELETE /mocks/<name>` | Delete a mock |
| `/m/<name>/…` | The mock itself. It answers as described above |
| `GET /health` | Whether the service is up. `HEAD` works too; other methods, such as the `OPTIONS` that HAProxy sends unless told otherwise, get `405`. (Until version 0.43 it was `/healthz`) |
| `GET /openapi.json` | All of this in OpenAPI 3.1, to generate a client from. It needs no token |

### Who can use it

- **`APIWARD_TOKEN`** is for everything under `/mocks`. Without it, the service only starts on `127.0.0.1`, and only answers to `localhost`.
- **`APIWARD_MOCK_TOKEN`** is for the mocks. Without it, everyone who can reach the service can use them. With it, requests to them need an `X-Mock-Token` header. (`Authorization` is for the API that is mocked.)
- **A page.** With `--docs`, `/docs` shows [the uploaded APIs](#see-it-in-a-browser), and the service itself, to upload from a browser. Who can open it can read the descriptions, and sees the names of all mocks. If there is an `APIWARD_MOCK_TOKEN`, the page asks for it first, and keeps it until the tab is closed.
- **Encryption.** The service speaks HTTP. Put a proxy with HTTPS in front of it if the network isn't private, and let it pass on `Host` and set `X-Forwarded-Proto`. If the proxy is on the same computer, leave out `--host`.
- **Web pages.** Answers have `Content-Security-Policy: sandbox`, so that a page in a description can't change other mocks. The description's own policy is replaced.

### What it takes and keeps

- **One file.** A description can't refer to other files; `problems` lists the references that lead nowhere, and patterns that can't be read (the first 20, and how many more there are). Bundle it first if it has several.
- **Storage.** The folder has one file for each mock, with the description in it. They are there again after a restart. What isn't uploaded again for `--keep` days (default: 30) is deleted. Only one service can use a folder.
- **Limits.** Each description runs in a process of its own, with 512 MB of memory and `--timeout` seconds for each answer. One that is too slow or too large is stopped, and the others go on. An answer can have 10 MB, and a mock is at the paths of at most 20 servers.
- **How many.** A service has at most 500 mocks. Eight of them run at the same time; others start when they are asked for something, which takes a moment.

### Errors of the service

Errors of the service itself are [problem details](https://www.rfc-editor.org/rfc/rfc9457) with a `code` for programs. What a mock answers in the name of its API has the format of that API. When the mock of an API can't do what a request asks for, such as `Prefer: code=999`, or the request breaks the contract, its problem details have no `code`.

<details><summary>All codes</summary>

| `code` | Status | |
|---|---|---|
| `NOTHING_SENT` | `400` | The request has no body |
| `INVALID_NAME` | `400` | This can't be the name of a mock or a session |
| `TOKEN_REQUIRED` | `401` | There is no token, or not the right one |
| `LOCAL_ONLY` | `403` | Without a token, the service only answers to localhost |
| `NOT_FOUND` | `404` | There is nothing at this path, or no mock with this name |
| `METHOD_NOT_ALLOWED` | `405` | The path takes other methods, which are in `Allow` |
| `REQUEST_TIMEOUT` | `408` | The body of the request didn't arrive in time |
| `TOO_LARGE` | `413` | The request is larger than the service takes, or its answer needs more memory than a mock has |
| `UNSUPPORTED_ENCODING` | `415` | The request is compressed |
| `DESCRIPTION_UNREADABLE` | `422` | The text isn't an OpenAPI description that can be used, or reading it takes too much time or memory |
| `INTERNAL_ERROR` | `500` | Something went wrong in the service. Its log has the details |
| `BUSY` | `503` | Not possible at the moment, mostly because there are too many requests. Wait as long as `Retry-After` says |
| `TIMEOUT` | `504` | The answer of a mock took longer than the service allows |
| `NO_ROOM` | `507` | The service has as many mocks as it can have. Delete one first |

</details>

## Options

| Option | What it does |
|---|---|
| `--port <number>` | Default: `APIWARD_PORT`, or 4010 |
| `--host <address>` | Default: `127.0.0.1`, which only this computer can reach. In a container, use `0.0.0.0`, as in [this example with Docker](service.md#all-servers-at-the-same-time) |
| `--seed <number>` | Default: 1 |
| `--invalid-status <400-499>` | Default: 422. An operation that documents only `400` gets [that one](#errors-in-the-contracts-own-format) |
| `--strict` | Also refuse [names that aren't in the contract](#names-that-arent-in-the-contract). Default: off |
| `--max-body <MB>` | Default: 10, at most 500 |
| `--drop <operation:count>` | Give [no answer](#test-retries) to the first valid requests for an operation. Can be repeated; not with `--uploads` |
| `--config <file\|folder>` | Use this config instead of searching for `.apiward.yaml` |
| `--state` | Remember what requests make, [for each session apart](#flows-a-mock-that-remembers). Default: off; not with `--uploads` |
| `--docs` | Show the APIs [at `/docs`](#see-it-in-a-browser). Default: off |
| `--uploads <folder>` | Take descriptions over HTTP, and keep them in this folder |
| `--keep <days>` | With `--uploads`: default 30 |
| `--timeout <seconds>` | With `--uploads`: default 30 |

Web pages from `localhost` can call the mock (CORS). Pages from elsewhere can't read its answers.

The log has paths and the names of fields, but no queries, headers or values, as those can have credentials. The one exception is `Idempotency-Key`, which isn't logged with `--uploads`.

It runs until you stop it, with exit code 0. Exit code 3 means that it couldn't start: a description or the configuration is wrong, or the port is taken.

## What it doesn't do

- Start with an API that has more than 1,000,000 operations.
- GraphQL.
- Remember what you `POST`, unless you start it [with `--state`](#flows-a-mock-that-remembers).
- Look into multipart forms and binary bodies, or XML that it receives.
- Write XML from a schema. Give the response an example that is the XML text.
- Make text for patterns with lookaheads, `\b`, `\p{…}` or back references. Give the schema an example.
- Use the `servers` of a single path or operation.
- Forward requests to a real API and check them. [`apiward verify --proxy`](verify.md) does that.
