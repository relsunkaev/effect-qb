# Contributing

## Workflow

- Keep changes focused and small.
- Run `bun test`, `bun run test:types`, and the package build before opening a PR.
  The type check regenerates the README examples and runs TSRS on both projects, just as CI does.
- Update docs and changelog entries together with behavior changes.
- Do not commit generated `dist` artifacts.

## Releases

- Release commits are created by `bun run release`.
- Keep release-related changes isolated from feature work when possible.
- Compare the [acceptance criteria](docs/foundations.md) with the request and
  record evidence for each requirement on the candidate revision.
- Wait for all checks on the merged commit before dispatching publication.
  The publish workflow checks the exact commit, required job names and individual
  steps before creating a tag. Keep `scripts/verify-release-ci.ts` in sync with CI.
