# Contributing

## Workflow

- Keep changes focused and small.
- Use `bun run test:types:dev` for quick local feedback. It regenerates the README examples and checks both type projects with TSRS.
- Run `bun test`, `bun run test:types`, and the package build before opening a PR.
  CI, declaration builds and benchmark traces use `tsgo`.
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
