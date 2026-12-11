# Contributing to StackGen Auth

Thank you for helping improve `stackgenhq/auth`.

## Repository layout

- `action.yml`: the action's inputs, outputs and runtime.
- `src/index.mjs`: entry point.
- `src/main.mjs`: reads inputs, runs the exchange, writes outputs.
- `src/exchange.mjs`: input validation and the RFC 8693 token exchange with retries.
- `src/runner.mjs`: the small part of the GitHub Actions runner interface the action uses (inputs, outputs, environment files, masking, OIDC token request).
- `test/`: unit tests (`node:test`) and `fake-stackgen.mjs`, the local exchange endpoint the self-test workflow uses.
- `.github/workflows/`: `test.yml` (unit tests and actionlint), `self-test.yml` (the action with a real GitHub OIDC token), `release.yml` (moves the major tag).

## Development

You need Node.js 24 or later. There is nothing to install.

```bash
npm test
```

Before you open a pull request:

1. Add or update unit tests for every behaviour you change.
2. Keep the action free of runtime dependencies. If you need a library, open an issue first.
3. Never log a token, a request body or a response body. Mask any new secret value with `setSecret` before it is used.
4. Update `README.md` and `action.yml` together when inputs or outputs change, and add an entry under **Unreleased** in `CHANGELOG.md`.
5. Pin any new third-party action in a workflow to a full commit SHA, with the version in a comment.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`, `test:`, `chore:`.

## Releases

Maintainers publish a GitHub release tagged `vX.Y.Z` from a commit on `main` whose **Test** and **Self-test** runs passed. The **Release** workflow then moves the `vX` tag to it.
