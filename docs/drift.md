# Is what you publish what you reviewed?

A repository can pass all checks while the description in your portal, in your gateway or at `/openapi.json` is an old one, or was changed by hand. `apiward drift` fetches the published description and compares it with your file.

```bash
npx apiward drift https://api.example.com/openapi.json openapi.yaml
npx apiward drift https://api.example.com/openapi.json --api shop     # an API from .apiward.yaml
npx apiward drift https://api.example.com/openapi.json openapi.yaml --format json --output drift.json
```

```
openapi.yaml and https://api.example.com/openapi.json
  sha256:edef3cdace3da01621ed4f39fd25a73c7e91c1f2b9c3371ef4a1be274c028b97

  ✖ breaking GET /orders was removed  operation-removed
  · safe     GET /items was added  operation-added

  2 places with another value:
    /paths/~1orders
    /paths/~1items

✖ What is published isn't what was reviewed
```

The changes go from the file that you reviewed to what is published, and mean the same as in [`apiward diff`](breaking-changes.md). Below them are all places with another value, also those that no client notices, such as an example. The first 20 are shown. How a description is written doesn't matter: YAML and JSON with the same content are the same.

`sha256` is the digest of the bytes that were fetched. The query of the address isn't shown, because it can have a token in it.

| Exit code | |
|---|---|
| 0 | What is published is what was reviewed |
| 1 | It differs |
| 3 | It can't be fetched or read, so nothing was compared. A sign-in page instead of the description is this too, and a key that is there twice: some tools take the first value, others the last |

## When to run it

After each deployment, and every night to find what somebody changed by hand:

```yaml
on:
  schedule:
    - cron: "0 5 * * *"
jobs:
  drift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: npx apiward drift https://api.example.com/openapi.json openapi.yaml
```

Compare with the release that is deployed. If `main` is ahead of it, check out its tag first, or the job reports what you haven't released yet.

## What differs on purpose

A build often writes the real version into the description, or a deployment sets its address. Leave these places out with JSON pointers:

```bash
npx apiward drift https://api.example.com/openapi.json openapi.yaml --ignore /info/version --ignore /servers
```

These places are taken out of both descriptions before they are compared, with everything below them. It is for parts that stand for themselves, such as `info`, `servers`, `x-…` or a path that a gateway adds. `components` and the version of OpenAPI can't be left out, because other parts depend on them, and neither can a part of a list or of what a `$ref` leads to: leave out the whole. A place that a reference elsewhere leads to is refused too. The output names each one, and says whether it differs, so a green result hides nothing. A pointer that neither description has is probably a mistake, and is named as well. In Git Bash on Windows, write `--ignore '#/info/version'`, because it changes what starts with a slash.

## Credentials

`--header` sends a header, with its value from an environment variable:

```bash
PORTAL_AUTH="Bearer …" npx apiward drift https://portal.example.com/openapi.json openapi.yaml --header Authorization=PORTAL_AUTH
```

The value itself can't be given as an option, because others on the computer can see those. An address with a password in it is refused.

## What it doesn't do

- It doesn't follow redirects, which could lead credentials to somebody else. Use the address that it leads to.
- It doesn't take `http://` addresses, except of this computer or with `--allow-http`.
- It doesn't fetch files that the published description refers to. Publish it as one file.
- It stops after 30 seconds, or 50 MB.

Your own description can have several files. The published one then has their content in the place of the references, or in its components, whatever they are called there: that is the same. Only for a `discriminator` without a mapping do the names of the variants in `oneOf` and `anyOf` count, because clients send them. A file that only a discriminator's `mapping` names isn't read. Then the exit code is 3, and the output names the file ([#290](https://github.com/rahuljhs/apiward/issues/290)).
