# Test cases from a contract

`apiward cases` makes requests that test the limits of an OpenAPI description: the largest value that is allowed and the one just above it, a required field that is missing, a request without credentials. You don't have to write them, and they change when the contract does.

```bash
npx apiward cases openapi.yaml --output cases.jsonl
```

```
123 cases: 45 valid, 70 that break the contract, 8 that it doesn't define
18 left out:
  placeOrder/body/handover/address/null: the contract allows it
  …
```

It works in three steps:

1. `apiward cases` writes the requests into a file. It sends nothing.
2. [Your own tests send them](#send-them), to a system that may be changed: valid requests create and delete things.
3. [`apiward verify`](verify.md) compares the answers with the contract.

For one operation of an API in `.apiward.yaml`:

```bash
npx apiward cases --api orders --operation placeOrder
```

## What is in a case

Each line of the file is a JSON object. One of them, with line breaks:

```json
{
  "case": "placeOrder/body/items/too-many",
  "api": "orders",
  "operation": "placeOrder",
  "about": "The body at /items: one item more than 20",
  "expect": "refused",
  "statuses": ["422"],
  "request": {
    "method": "POST",
    "url": "/v1/orders",
    "headers": { "authorization": "Bearer mock-token", "content-type": "application/json" },
    "body": "{…}"
  }
}
```

| `expect` | What it means |
|---|---|
| `accepted` | The contract allows the request. `statuses` has the documented `2xx` and `3xx` |
| `refused` | The contract forbids it. `statuses` has the documented ones that fit best, such as `401` without credentials. If it is empty, the contract doesn't say how the API refuses a wrong request |
| `undefined` | The contract allows it, but doesn't say what it does |

Before you send them, look at two things:

- **Credentials** in `headers` are made up, such as `Bearer mock-token`. Replace them with those of a test account. In the case `no-credentials`, there are none.
- **`needs`** is a list of what the contract can't know, such as `"drinkId" in the path must exist`, or must not. For an upload, it says that the file must be one that the API takes. The IDs are examples, so replace them with real ones, or expect a `404`.

An API can also refuse an `accepted` request for a reason that isn't in the contract, for example an order of a drink that isn't on the menu.

## What they test

| What | Cases |
|---|---|
| Numbers | The minimum and maximum, and just outside. Not whole, or not a multiple |
| Texts | The least and greatest length, and one character less and more. A wrong format or pattern |
| Lists | The least and greatest number of items, and one less and more. The same item twice, if that isn't allowed |
| Fixed values | Each of the first 20, and one that isn't allowed |
| Fields and parameters | Each required one missing, only the required ones, `null`, a wrong type, and a name that the contract doesn't have |
| The whole request | No credentials, no body, a body that isn't JSON, another media type, and an ID that doesn't exist |

Each case changes one thing in a valid request, and is checked with the contract before it is written. There is no case if something else in the contract contradicts it, or allows what the case should break. The command lists the first 10 of these with the reason, and `--all` lists all of them.

**Unknown names** are worth a look. OpenAPI can't say whether a misspelled query parameter is refused, so these cases are `undefined`. But a search with `?stauts=open` that returns everything looks as if it worked, to people and to AI agents. Decide it once, so that all operations of your API do the same. If they don't, [`apiward verify`](verify.md#what-it-reports) says which ones differ.

The same description and `--seed` always give the same cases. An operation has at most 200.

## Send them

Any test framework can read the file. This script for Node sends each request, and adds the answer to the line. It prints the cases that got another status than expected:

```js
// send.mjs: node send.mjs http://localhost:3000 < cases.jsonl > traffic.jsonl
import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
  const test = JSON.parse(line);
  const { method, url, headers, body } = test.request;
  let answer;
  try {
    answer = await fetch(process.argv[2] + url, { method, headers, body, redirect: "manual" });
  } catch (err) {
    // Also for what fetch can't send, such as a GET with a body
    console.error(`${test.case}: not sent, ${err.cause?.message ?? err.message}`);
    continue;
  }
  const { status } = answer;
  const right = test.expect === "refused" ? status >= 400 && status < 500 : test.expect === "undefined" || status < 400;
  if (!right) console.error(`${test.case}: ${status}, expected ${test.statuses.join(" or ") || test.expect}`);
  console.log(JSON.stringify({ ...test, response: { status, headers: Object.fromEntries(answer.headers), body: await answer.text() } }));
}
```

[`apiward verify`](verify.md) then compares the answers with the contract too: their bodies, headers and statuses, and wrong requests that were accepted.

```bash
npx apiward verify traffic.jsonl --spec openapi.yaml
```

To try all of this without an API, start [a mock](mock.md) with `npx apiward mock openapi.yaml`, and send the cases to it:

```bash
node send.mjs http://127.0.0.1:4010 < cases.jsonl > traffic.jsonl
```

```
getDrink/path/not-found: 200, expected 404
getOrder/path/not-found: 200, expected 404
cancelOrder/path/not-found: 204, expected 404
```

The mock has whatever it is asked for, so only the cases with an ID that doesn't exist get another status.

The exit code of `apiward cases` is 0, also for an API that has no cases, such as one in GraphQL, and 3 if a file or the configuration is wrong. What there is no case for is in the output. Whether the API passes is for your script to say, as above, or for [`apiward verify`](verify.md).

## What it can't do

- In bodies, only the values of JSON and `application/x-www-form-urlencoded` are changed. Uploads have the cases for the whole request, with a small text as the file. For operations that only take XML or a binary body, there are just the cases without the body, without credentials or with another media type.
- Some values in queries and forms can be written in several ways, and OpenAPI doesn't say which, such as a list with `style: deepObject`. They have no cases.
- Read-only fields aren't sent. Long bodies only have what is required and the field that is tested.
- Limits that belong together aren't tried together, such as the largest number of the largest items.
- In `oneOf` and `anyOf`, only one variant is used.
- An API with more than 1,000,000 operations has no cases.
- GraphQL has no such cases.
