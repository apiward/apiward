# Is what you publish what you reviewed?

A repository can pass all checks while the description in your portal, in your gateway or at `/openapi.json` is an old one, or was changed by hand. `apiward drift` fetches the published description and compares it with your file.

```bash
npx apiward drift https://api.example.com/openapi.json openapi.yaml
npx apiward drift https://api.example.com/openapi.json --api shop       # an API from .apiward.yaml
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

It works for OpenAPI, Swagger 2.0 and GraphQL schemas. The changes go from the file that you reviewed to what is published, and mean the same as in [`apiward diff`](breaking-changes.md). Below them are all places with another value, also those that no client notices, such as an example. The first 20 are shown. How a description is written doesn't matter: YAML and JSON with the same content are the same.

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

The output names each one, and says whether it differs, so a green result hides nothing:

```text
  Left out:
    /info/version  (differs)
    /servers  (differs)

✔ What is published is what was reviewed
```

These places are taken out of both descriptions before they are compared, with everything below them. Some can't be left out, and the exit code is 3 then:

- `components` and the version of OpenAPI, because other parts depend on them.
- A place that a reference elsewhere leads to.
- A part of a list, or of what a `$ref` leads to. Leave out the whole list, or the place with the `$ref`.

A pointer that neither description has is probably a mistake, and is marked `(in neither of them)`. In a pointer, a `/` inside a name is written `~1`, as in `/paths/~1health`. `--ignore` is for OpenAPI only.

In Git Bash on Windows, write `--ignore '#/info/version'`, because it changes what starts with a slash.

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

## If your description has several files

The published one then has their content in the place of the references, or in its components. That is the same, whatever the components are called there.

Names count in one case: a `discriminator` without a `mapping`. Clients send the names of the schemas there, so those of the variants in `oneOf` and `anyOf` are compared. Names of schemas that only extend the parent with `allOf` [aren't compared yet](https://github.com/apiward/apiward/issues/293), so give such a discriminator a `mapping`.
