# An API in several files

One API, whose paths and schemas are in files of their own, and a rule of the team in `.apiward.yaml`. Each problem is reported in the file that has it:

```console
$ npx apiward check
specs/orders/v2/openapi.yaml
  specs/orders/v2/openapi.yaml:1:1  warn   Operations use tags ("orders") but there is no top-level tags list to describe them  apiward/tags-defined
    The top-level tags list gives each group its description and order in the docs; a tag missing from it is usually a typo or a forgotten entry.
    How to fix: Correct the tag if it is misspelled. Otherwise add it to the top-level `tags` with a `description`.
  specs/orders/v2/openapi.yaml:3:3  info   info has no contact (name, email or url of the owning team)  apiward/info-contact
    Consumers need to know who owns the API when something breaks or a change is needed.
    How to fix: Add a `contact` to `info`, with the `name` of the owning team and an `email` or `url` that stays valid.
  specs/orders/v2/openapi.yaml:3:3  info   info has no license  apiward/info-license
    Public APIs and published specs should state the terms they can be used under.
    How to fix: Add a `license` to `info` with its `name`, such as Apache-2.0. For an internal API, turn this rule off.
  specs/orders/v2/openapi.yaml:14:5  warn   POST /orders/{orderId}/items documents no error responses (4xx)  apiward/error-responses
    Clients need to know what a failed request looks like (validation errors, not found, unauthorized) to handle it; `default` alone doesn't say which client errors can happen.
    How to fix: Add the errors that clients can cause, such as "400" for input that isn't valid, "401" without access and "404" for something that doesn't exist. Share one response in `components/responses`.
  specs/orders/v2/openapi.yaml:14:5  info   POST /orders/{orderId}/items has no tags  apiward/operation-tags
    Tags group operations in docs and SDKs; untagged operations end up in a catch-all section.
    How to fix: Add `tags` with the group it belongs to in the docs, such as `tags: [pets]`.
  specs/orders/v2/openapi.yaml:14:5  error  POST /orders/{orderId}/items uses {orderId} but declares no "in: path" parameter named "orderId"  oas3.1/path-params-declared
    Every {variable} in a path must be declared as a required path parameter, and every path parameter must appear in the path; otherwise generated clients and servers can't bind the URL.
    How to fix: Declare each {variable} of the path under `parameters` with the same name, `in: path` and `required: true`. Remove path parameters that the path doesn't use, or correct the name.
  specs/orders/v2/openapi.yaml:15:7  warn   Every operation needs at least one tag (used to group the docs)  acme/operation-tags
  specs/orders/v2/openapi.yaml:30:11  warn   Security scheme "partnerKey" sends the API key in the query string  apiward/no-apikey-in-query
    Query strings end up in server logs, proxies and browser history, which leaks the key; send API keys in a header instead.
    How to fix: Change it to `in: header`, such as X-API-Key. Accept both until clients have moved.

specs/orders/v2/paths/orders.yaml
  specs/orders/v2/paths/orders.yaml:1:1  warn   GET /orders documents no error responses (4xx)  apiward/error-responses
  specs/orders/v2/paths/orders.yaml:6:7  info   Parameter "status" (in query) has no description  apiward/parameter-description
    A parameter name alone rarely says what values are accepted or what they change; the description is what client developers read.
    How to fix: Add a `description` that says what it changes, which values it accepts and what happens without it.
  specs/orders/v2/paths/orders.yaml:31:1  warn   POST /orders documents no error responses (4xx)  apiward/error-responses

✖ 1 error, 6 warnings, 4 info in 1 API
[exit code 1]
```

[More about `.apiward.yaml`](../../docs/getting-started.md).
