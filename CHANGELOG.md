# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added

- Documentation site at https://stackgenhq.github.io/auth/, deployed from `docs/` by the GitHub Pages workflow.

## [1.0.0]

### Added

- Exchange the job's GitHub OIDC token for a StackGen token under a trust policy (RFC 8693).
- Inputs `trust-policy-id`, `audience`, `stackgen-url`, `workspaces`, `permissions`, `ttl-seconds`, `export-token` and `retries`.
- Outputs `token`, `expires-at`, `expires-in`, `workspaces` and `permissions`; `STACKGEN_TOKEN` exported for later steps.
- Retries on network errors, HTTP 429 and HTTP 5xx, with a fresh OIDC token for every attempt.

[Unreleased]: https://github.com/stackgenhq/auth/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/stackgenhq/auth/releases/tag/v1.0.0
