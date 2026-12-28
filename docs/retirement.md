# Can a deprecated API go?

When you [replace an API with a new version](flows.md#4-make-a-breaking-change), the old one stays until nobody calls it. `apiward retirement` shows who still does, by what recorded traffic says.

First say in [`.apiward.yaml`](configuration.md) which API is deprecated, until when, and what replaces it:

```yaml
# .apiward.yaml
apis:
  orders-v1: { entry: v1.yaml, status: deprecated, sunset: 2027-01-05 }
  orders-v2: { entry: v2.yaml, supersedes: orders-v1 }
```

Then name a [recording](verify.md#recordings), such as a HAR file, or several. The best place to make one is where all clients go through, such as a gateway.

```bash
npx apiward retirement traffic.har
```

```text
orders-v1  deprecated, sunset 2027-01-05, in 8 days
  Still used: 3 requests for 2 of 3 operations, last on 2026-12-20
    GET /orders  2 requests (200: 2), last on 2026-12-20
    GET /orders/{id}  1 request (404: 1), last on 2026-12-03
  Not called in this recording:
    DELETE /orders/{id}
  orders-v2 replaces it: 1 request for 1 of 2 operations, last on 2026-12-24
  → Keep it for now. Move the clients of the operations above to orders-v2, then record again

Recording: 5 requests, from 2026-11-01 to 2026-12-24
  The recording has requests on 4 days. Clients that call less often, such as once a month, can be missing
  1 request fits no API of the project, so nothing is said about it
```

## What the result means

| Result | Meaning |
|---|---|
| **Still used** | There are requests for it. An error such as a 404 counts too, and so does a request without an answer: somebody called |
| **No request in this recording** | There are none, and the recording was made where they would be: it has requests to a host in the API's `servers`. If it only has paths, or no description has a host, requests for the API that replaces it count instead |
| **Unknown** | Nothing shows that the recording was made where its clients call. Or there are requests that can be for it or for something else |

**It never says that an API can go.** A recording only has the clients that called while it was made. The report says when it has requests on fewer than 30 days, when it ended more than 14 days ago, and when it doesn't say when requests were sent. Whether to retire the API is up to its owner; the command changes no file.

## Which requests count

**When two versions have the same paths**, only the address tells them apart. If a request could be for either, it is counted for none, and the report says how many there were. To avoid that:

- Give each version its own address in `servers`, and list all addresses that it has. Once some requests in the recording go to a host in `servers`, those to other hosts are unclear.
- Record where clients call these addresses. Tests often call both versions at one that no description has.

**Requests that the contract doesn't have**, but that are below the server's path, are counted without an operation. For GraphQL, that includes queries that only got errors, persisted queries without their text, and WebSockets, if the API has its `endpoint` in `.apiward.yaml`. While there are such requests, the list of operations that weren't called has another title, as some can be for these.

APIs that are already `retired` are left out unless you name them with `--api`.

The output has numbers and names from the contract. It has no addresses, values or anything else about who called.

## Options

| Option | |
|---|---|
| `--api <id>` | This API, whatever its status is. Can be repeated. Without it: all that have `status: deprecated` |
| `--format json` | For scripts: `evidence` is `used`, `not-seen` or `unknown` |
| `--output <file>` | Write the report to a file |
| `--all` | List every operation, and not only the first 10 |

The exit code is 0 when there is a report, whatever it says, and 3 if a recording, a reported API or its replacement can't be read, or if no request fits any API of the project.

To see how often recorded requests use what a single change touches, use [`apiward diff --traffic`](breaking-changes.md#what-recorded-traffic-uses).

When nobody calls it any more, [remove the API](breaking-changes.md#removing-an-api).
