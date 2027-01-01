# Test cases from a contract

An order has a quantity from 1 to 10. `apiward cases` makes requests at these limits, and some that break the contract:

```console
$ npx apiward cases openapi.yaml --output cases.jsonl
16 cases: 3 valid, 11 that break the contract, 2 that it doesn't define
```

Each line of the file is [a request and what to expect](../../docs/cases.md#what-is-in-a-case). Your tests [send them](../../docs/cases.md#send-them).
