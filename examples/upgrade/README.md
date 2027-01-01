# Go to a later OpenAPI version

OpenAPI 3.1 writes `nullable` and `exclusiveMinimum` in another way. `apiward upgrade` [changes them](../../docs/upgrading.md#from-30-to-31) and keeps the comment:

```console
$ npx apiward upgrade openapi.yaml --output new.yaml
✔ Upgraded openapi.yaml from 3.0.3 to 3.1.0

  Compared with before: nothing changes for clients.
```

Whether the two files promise the same:

```console
$ npx apiward diff openapi.yaml new.yaml
new.yaml  3.0.3 → 3.1.0
  0 breaking, 0 risky, 0 safe

✔ No breaking changes that fail this check
```
