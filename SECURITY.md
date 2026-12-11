# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| `v1` (latest `v1.x.y`) | :white_check_mark: |

## Security design

`stackgenhq/auth` holds credentials for the rest of a job, so it keeps these properties:

1. **No stored secret.** The only credential it uses is the job's GitHub OIDC token, which GitHub issues per run when the job has `id-token: write`.
2. **Masked before use.** The OIDC token and the StackGen token are registered with the runner's log masking before they are used or written anywhere.
3. **Never logged.** Errors name the HTTP status and the RFC 6749 error code from StackGen, never a request or response body that could hold a token.
4. **HTTPS only.** `audience` and `stackgen-url` must be `https://` URLs without embedded credentials. Plain `http://` is accepted only for loopback addresses, for testing.
5. **Single use.** Each exchange attempt requests a fresh OIDC token, so a retry never re-sends a token that may already have been spent.
6. **No dependencies.** The action runs its source directly on Node.js 24, with no third-party packages and no bundled build output.

## Reporting a vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

- Use [GitHub private vulnerability reporting](https://github.com/stackgenhq/auth/security/advisories/new) on this repository, or
- Email **security@stackgen.com** with the steps to reproduce and the workflow configuration involved.

We acknowledge reports within 48 hours and coordinate disclosure once a fix is released.
