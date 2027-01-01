# Start with an API that has problems already

A new rule finds something in an old API, which nobody has the time to change now:

```console
$ npx apiward check
openapi.yaml
  openapi.yaml:6:7  error  Every GET needs a summary  shop/get-has-summary

✖ 1 error in 1 API
[exit code 1]
```

A [baseline](../../docs/configuration.md#baselines) accepts what is there today:

```console
$ npx apiward baseline
✔ shop: 1 issue recorded in .apiward/baselines/shop.json
```

From now on, only new problems fail:

```console
$ npx apiward check
✔ No problems in 1 API (1 baselined)
```

Commit the file, so that the pipeline and your team have the same one. `npx apiward check --show-suppressed` still lists what is in it.
