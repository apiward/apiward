# Prove what passed

A pipeline checks an API, and later something else publishes it: a job for the registry, a gateway, another team. `apiward attest` writes a manifest that connects the two. It has a hash of each file that passed, so that anyone can see whether what is being published is the same.

Write it in the pipeline of the release:

```bash
npx apiward attest --base v1.4.0 --context ci --output apiward-manifest.json
```

It runs `check` for the APIs in [`.apiward.yaml`](configuration.md), and `diff` against `--base`. **There is a manifest only if everything passes**, by your [gate](service.md#decide-what-is-mandatory) if you have one. Otherwise it says what failed, and the exit code is that of `check` or `diff`.

Give the manifest to whoever publishes the files, together with them. Before the deployment, compare the two. Here, the files are in the folder `release/`:

```bash
npx apiward attest verify apiward-manifest.json release/
```

```text
✔ orders 1.5.0: 2 files, as attested

apiward-manifest.json: Apiward 0.62.2, commit eb8f8350b3cf, compared with 63fa3275a87b
Rules: ce92f72f5a1c (the files with the rules weren't looked at; --policy does that)
```

If somebody changed a file in between, it says which:

```text
✖ orders 1.5.0: not what was attested
    changed  schemas/order.yaml

apiward-manifest.json: Apiward 0.62.2, commit eb8f8350b3cf, compared with 63fa3275a87b
Rules: ce92f72f5a1c (the files with the rules weren't looked at; --policy does that)
```

This runs no rules, and needs no config, git or network. The exit code is 0 if the files are the same, 1 if not, and 3 if the manifest can't be used.

Apiward does this for its own services: each [release](https://github.com/apiward/apiward/releases) from 0.67.0 on has their descriptions, and a manifest of what passed since the release before. The manifest is signed with [GitHub's artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations), which the GitHub CLI checks:

```bash
gh attestation verify apiward-manifest.json --repo apiward/apiward \
  --signer-workflow apiward/apiward/.github/workflows/release.yml
```

## In GitHub Actions

The [GitHub Action](ci.md#github-actions) writes the manifest in the same step that checks the APIs, with its input `attest`. In the workflow of a release:

```yaml
- uses: apiward/apiward/action@v0.66
  id: apiward
  with:
    base: v1.4.0   # the last release
    attest: apiward-manifest.json
- uses: actions/upload-artifact@v7
  with:
    name: apiward-manifest
    path: ${{ steps.apiward.outputs.manifest-file }}
```

If something fails, there is no manifest and the step fails.

## Sign it

The manifest isn't signed: who can change the files could change it too. Sign it where you make it, and check the signature **before** `attest verify`. Apiward has no keys. For example, with [cosign](https://docs.sigstore.dev/) in GitHub Actions, where the job needs `permissions: { id-token: write }`:

```bash
cosign sign-blob --yes --bundle apiward-manifest.sigstore.json apiward-manifest.json
```

Before the deployment:

```bash
cosign verify-blob --bundle apiward-manifest.sigstore.json \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity https://github.com/acme/orders/.github/workflows/release.yml@refs/heads/main \
  apiward-manifest.json
npx apiward attest verify apiward-manifest.json release/
```

## What is in it

| Field | |
|---|---|
| `apiward` | The version that checked. Another version can have other built-in rules |
| `source` | The commit. `modified` is there if some of the files weren't as in that commit |
| `base` | The commit that `--base` was. Without it, nothing was compared |
| `policy` | The rules: the hashes of the config, `apiward.lock`, waivers, baselines and your own rules, the packs with their checksums, and the `--context`. `absent` has those of the files that aren't there, such as the waivers of a project without any. `digest` is one hash for all of it, so the same rules have the same one |
| `apis` | For each API: its ID and version, the hashes of the entry file and of every local file that it refers to, and what was found. That includes the files of `externalValue` and of code samples in extensions, which no rule looks at. Links in texts don't count |
| `apis[].check` | How many errors, warnings and infos there are, and how many a baseline or waiver `accepted`. With a gate, an API can pass with errors |
| `apis[].diff` | How many changes there are, and how many of the breaking ones a waiver `accepted`. Or `"new"` for an API that the base doesn't have |
| `apis[].notChecked` | Mandatory rules that nothing looked at: `traffic/…`, which is for [`apiward verify`](verify.md), and `breaking-changes` if there is no `--base` |
| `apis[].remoteReferences` | How many references lead to other servers. Those files aren't read, so nothing is said about them |
| `apis[].absent` | Files that were looked for and weren't there. If one is there later, it counts as added |
| `removed` | APIs that the base had and the project doesn't any more |

It has no part of the descriptions, no reasons of waivers and no credentials, only paths, IDs, versions, numbers and hashes. The same files, commits, rules and version of Apiward give the same manifest, to the byte. It has no date for that reason. [Waivers can expire](configuration.md#waivers), so the same command can fail on a later day.

## The result for scripts

`attest verify --format json` has this:

| Field | |
|---|---|
| `version` | `1` |
| `ok` | Whether everything is the same, as in the exit code |
| `apis` | For each API its `id` and `version`, how many files are the `same`, and the paths that are `changed`, `missing` or `added` |
| `policy` | The same four for the files with the rules. Only with `--policy` |

## Good to know

- **Paths start at the folder that has all of the files**, which is normally the one with `.apiward.yaml`. Keep the same folders in the release, and name the folder that they are in.
- **Hashes are of the exact bytes.** If git on one computer writes other line ends, or a tool formats the files, they are changed. Attest the files that you publish, not those that they are made from.
- For GraphQL, a new file that fits the patterns of the API counts too, because it can change the schema. For OpenAPI, files that nothing refers to make no difference.
- The files with the rules don't have to be in the release. With `--policy`, they are compared as well. To accept only certain rules, compare `policy.digest` with the one you expect.
- Commit before you attest, or `source` says `modified`.
- With `requireBase: true` in the [gate](service.md#decide-what-is-mandatory), `attest` needs `--base`.
- Patterns of a GraphQL API can have `*`, `**`, `?`, `[…]` and `{a,b}`, and upper and lower case count on every system. Others, such as `+(a|b)`, can't be written into a manifest.
- `--api <id>` attests or verifies only one API.

After the deployment, [`apiward drift`](drift.md) tells whether what is at the public address is what you reviewed.
