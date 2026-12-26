# 0011: Mocks can remember what a session made, and nothing else

- Status: Accepted
- Date: 2026-12-26
- Changes one point of [0008](0008-contract-aware-mocking.md), which put off mocks with state.

## Context

ADR 0008 left out mocks that remember, because "most mock tools that offer them become small databases". But a client that creates an order, reads it and deletes it can't be tested with a mock that has forgotten the order. People then write a backend for their tests, or fixtures that drift from the contract.

## Decision

1. `apiward mock --state` remembers the resources that requests make. Without it, nothing changes.
2. **The contract says what belongs together**, not a configuration of the mock: OpenAPI Links, or else paths (`/orders` and `/orders/{id}`).
3. The mock knows six things: a `POST` makes a resource, `GET` shows it or lists all of them, `PUT` and `PATCH` change it, `DELETE` removes it. It has no rules of a business, no queries and no relations.
4. **Sessions are apart.** `Prefer: session=<name>` chooses one, so tests can run at the same time. The same requests in a new session get the same answers.
5. It is only in memory, has limits, and `DELETE /__sessions/<name>` empties it.
6. Every answer still has to fit the contract. What is remembered is checked against the schema of the operation that shows it.

## Consequences

- Clients can be tested with whole flows, with nothing but the description.
- What the contract doesn't say, the mock can't know: that a cancelled order can't be changed, or that a deleted customer has no orders.
- A list has everything that the session made below its address. OpenAPI has no words for what a query parameter does, so the mock doesn't filter, sort or page. It says that there is no next page, so clients that follow pages come to an end.
- The format packs decide what a request does, and `@apiward/mock` keeps it, so another format can have it too.

## Alternatives considered

- **Scripts or a file with states:** a second description of the API, which drifts from the first.
- **A database:** what ADR 0008 warned about. Who needs one needs a real backend.
- **On by default:** a `GET` for a made-up id, which demos use, would get `404`.
