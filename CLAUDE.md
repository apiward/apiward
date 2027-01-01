# Apiward

[CONTRIBUTING.md](CONTRIBUTING.md) has the ground rules, commands and release steps. This file adds what is easy to miss.

## Before pushing

- Run `npm run ci` and read the result before you push, because a red pull request costs a full CI round.
- For changes to the playground, or to anything it bundles (the engine and the format packs), also run `npm run test:web`. `npm run ci` doesn't cover it.
- `docs/reference.md` and `docs/change-kinds.md` are generated. Change the rule or the kind, then run `npm run docs:reference`.
- The pages in `examples/` have what their commands print. A test compares it; after a wanted change, run `npm run examples`. A new command needs an example if it can run without a network or a server.
- `contracts/` has the OpenAPI descriptions of our own services, and is generated too. They keep every rule that we recommend, also those with severity `info`, without waivers: `packages/cli/test/own-services.test.ts` checks it, and new rule sets count there by themselves. When an endpoint changes, change its `description.ts`, then run `npm run contracts`. Each name has to be in `contracts/dictionary.yaml` with its meaning: `npm run apiward -- dictionary write --config contracts` adds new ones. CI fails on a breaking change; an intended one needs a waiver in `contracts/.apiward/waivers.yaml`.
- Importing `action/src/main.ts` runs the whole Action, so put code that tests need in its own module.

## Rules

- A bug you find and don't fix in the same change becomes a GitHub issue with the label `bug`, which also says what users can do until it is fixed, so it isn't lost in a chat or a commit message.
- Every kind of description we support needs a sample in the playground, because that is where people try it first: a folder in `examples/` with a page, and a button in `packages/web/index.html` (`scripts/samples.ts` connects them).
- Fix the code behind a code scanning alert instead of dismissing the alert. If no reasonable rewrite exists, ask first.
- Descriptions are untrusted input: `apiward serve`, the editor and the playground all parse them. Patterns and scans must take linear time; add hostile input to the `packages/cli/test/slow-input-*.test.ts` of its topic. They are several files so that they run at the same time: make a new one before one takes much longer than the others. Check times with `within` (or `quick`): the limit is for GitHub, which takes about 5 times as long, and here only a fifth of it is allowed.
- Windows is supported and its tests block merging. Build file URLs with `pathToFileURL`, and print paths with `/`.
- Don't post to the third-party projects that the corpus and history tests use.

## Review

Before merging a change to product code (`packages/`, `action/`) or to the release workflow, run `/code-review` on the pull request and fix what it confirms. [REVIEW.md](REVIEW.md) says what matters. Finish reviews before you run `npm run release`: its pull request merges itself when CI passes. That publishes to npm, the Marketplace and the image registry, and a published version can't be taken back. Until the release workflow is done, merge nothing that changes `.github/workflows`: GitHub then refuses to let it make the tag.

After opening a pull request, turn on auto-merge: `gh pr merge --auto --merge`. If the change needs a review as described above, finish the review and push its fixes first, because `main` requires no approvals and the pull request merges as soon as CI passes.
