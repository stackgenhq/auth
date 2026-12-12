# StackGen Auth

[![Test](https://github.com/stackgenhq/auth/actions/workflows/test.yml/badge.svg)](https://github.com/stackgenhq/auth/actions/workflows/test.yml)
[![Self-test](https://github.com/stackgenhq/auth/actions/workflows/self-test.yml/badge.svg)](https://github.com/stackgenhq/auth/actions/workflows/self-test.yml)

Authenticate GitHub Actions workflows to [StackGen](https://stackgen.com) with workload identity federation. The action trades the job's GitHub OIDC token for a short-lived StackGen token, so you do not store a StackGen API key in GitHub.

Read the guide at **[stackgenhq.github.io/auth](https://stackgenhq.github.io/auth/)**, and the [StackGen documentation](https://docs.stackgen.com/) for the StackGen side.

```yaml
permissions:
  id-token: write
  contents: read

steps:
  - uses: stackgenhq/auth@v1
    with:
      trust-policy-id: ${{ vars.STACKGEN_TRUST_POLICY_ID }}
      audience: ${{ vars.STACKGEN_AUDIENCE }}
  # STACKGEN_TOKEN is set, and masked in logs, for the rest of the job.
```

## How it works

```mermaid
sequenceDiagram
    participant Job as GitHub Actions job
    participant GitHub as GitHub OIDC provider
    participant StackGen
    Job->>GitHub: Request an OIDC token for the StackGen audience
    GitHub-->>Job: Signed token (repository, ref, workflow, run claims)
    Job->>StackGen: Exchange the token under a trust policy (RFC 8693)
    StackGen->>StackGen: Verify signature, issuer, audience, expiry, single use, then match the policy conditions
    StackGen-->>Job: Short-lived token for the policy's service account
    Job->>StackGen: API calls with Authorization: Bearer $STACKGEN_TOKEN
```

1. The action asks GitHub for an OIDC token for your StackGen audience. GitHub signs it and fills in claims about the run: repository and owner IDs, ref, event, workflow file, environment and run ID.
2. The action sends that token to your StackGen URL under a **trust policy**. StackGen checks the signature and the token's claims against the policy's conditions.
3. If they match, StackGen returns a token for the policy's **service account**, limited to the workspaces and permissions the policy grants and to a lifetime of at most one hour.
4. The action masks the token and exports it as `STACKGEN_TOKEN`.

Every exchange, allowed or denied, is recorded in the trust policy's exchange log in StackGen.

## Set up StackGen

You need to be an organization admin in StackGen.

1. Create a **service account** for the pipeline and give it a role in the workspaces it works in.
2. Add the GitHub Actions **workload identity provider** (issuer `https://token.actions.githubusercontent.com`).
3. Create a **trust policy** that maps your repository to the service account. The GitHub preset requires the repository's immutable `repository_id` and `repository_owner_id`, plus at least one of `ref`, `environment` or `job_workflow_ref`.
4. Copy the trust policy ID and the audience, and save them as GitHub Actions **variables** (not secrets) named `STACKGEN_TRUST_POLICY_ID` and `STACKGEN_AUDIENCE`. Neither grants access on its own.

See the [StackGen documentation](https://docs.stackgen.com/) for the full walkthrough and for how to write safe trust policies.

## Usage

### Deploy from `main` with a GitHub environment

```yaml
name: deploy
on:
  push:
    branches: [main]

permissions:
  id-token: write
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: stackgenhq/auth@v1
        with:
          trust-policy-id: ${{ vars.STACKGEN_TRUST_POLICY_ID }}
          audience: ${{ vars.STACKGEN_AUDIENCE }}
      - name: Call the StackGen API
        run: |
          curl -fsS -H "Authorization: Bearer $STACKGEN_TOKEN" \
            "${{ vars.STACKGEN_URL }}/appcd/api/v1/auth/me"
```

### Narrow the token for one job

A job can ask for less than the trust policy grants, never more.

```yaml
      - uses: stackgenhq/auth@v1
        with:
          trust-policy-id: ${{ vars.STACKGEN_TRUST_POLICY_ID }}
          audience: ${{ vars.STACKGEN_AUDIENCE }}
          workspaces: ${{ vars.STACKGEN_WORKSPACE_ID }}
          permissions: getAllEnvProfiles
          ttl-seconds: "600"
```

### Use the token output instead of the environment variable

```yaml
      - id: stackgen
        uses: stackgenhq/auth@v1
        with:
          trust-policy-id: ${{ vars.STACKGEN_TRUST_POLICY_ID }}
          audience: ${{ vars.STACKGEN_AUDIENCE }}
          export-token: "false"
      - run: ./deploy.sh
        env:
          MY_TOOL_TOKEN: ${{ steps.stackgen.outputs.token }}
```

### Jobs longer than the token lifetime

StackGen tokens last at most one hour and there is no refresh token. For a longer job, run the action again before the token expires: each run requests a fresh OIDC token and overwrites `STACKGEN_TOKEN` for the steps after it. The `expires-at` output tells you when the current token ends.

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `trust-policy-id` | Yes | | ID of the trust policy that maps this job to a service account. Not a secret. |
| `audience` | Yes | | Audience for the OIDC token, as shown when the trust policy was created, for example `https://acme.stackgen.com/tenants/<tenant-id>`. |
| `stackgen-url` | No | `STACKGEN_URL`, then the origin of `audience` | StackGen URL that performs the exchange. |
| `workspaces` | No | All of the policy's workspaces | Workspace IDs to narrow the token to, separated by commas, spaces or new lines. |
| `permissions` | No | Everything the policy grants | Permissions to narrow the token to, separated by spaces, commas or new lines. |
| `ttl-seconds` | No | The policy's maximum | Token lifetime, 60 to 3600 seconds. |
| `export-token` | No | `true` | Set `STACKGEN_TOKEN` for later steps. |
| `retries` | No | `3` | Retries after a network error, HTTP 429 or HTTP 5xx, with exponential backoff. Refusals are not retried. |

## Outputs

| Output | Description |
| --- | --- |
| `token` | The StackGen token. Masked in logs. |
| `expires-at` | When the token expires (RFC 3339). |
| `expires-in` | Seconds until the token expires. |
| `workspaces` | Workspace IDs the token can reach, separated by commas. |
| `permissions` | Permissions the token carries, separated by spaces. Empty when the token follows the service account's role. |

## Requirements

- The job needs `permissions: id-token: write`. Without it GitHub issues no OIDC token and the action fails.
- GitHub does not give OIDC tokens to runs for pull requests from forks, or to runs started by Dependabot. Those runs cannot use this action.
- StackGen refuses `pull_request_target` runs unless the trust policy opts in, because those runs execute a fork's code with the base repository's permissions.
- The action runs on Node.js 24 and works on GitHub-hosted and self-hosted runners that can reach your StackGen URL over HTTPS.

## Troubleshooting

| Message | What to check |
| --- | --- |
| `GitHub did not provide an OIDC token to this job` | Add `permissions: id-token: write` to the workflow or job. Fork pull requests and Dependabot runs never get one. |
| `StackGen refused the token exchange (HTTP 400): invalid_grant` | The token did not satisfy the trust policy. The policy's exchange log in StackGen names the failed check, for example a ref or workflow that does not match. |
| `StackGen refused the token exchange (HTTP 400): invalid_target` | `workspaces` or `permissions` asked for something the trust policy does not grant. |
| `Could not reach StackGen` | The runner cannot reach `stackgen-url`. Check the URL and the runner's network access. |

StackGen keeps denial details out of the response on purpose. The exchange log in StackGen has the reason for every denied exchange.

## Security

- No long-lived credential is stored in GitHub. The OIDC token is valid for minutes, can be exchanged once, and only for the audience you configured.
- Both the OIDC token and the StackGen token are masked before they can reach a log.
- The action has no runtime dependencies and ships its source as is, with no bundled `dist/`, so what runs is what you can read in [`src/`](src/).
- Pin the action to a full commit SHA if your policy requires it, for example `stackgenhq/auth@<sha> # v1.0.0`. Dependabot keeps SHA pins up to date.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Versioning

Releases follow [Semantic Versioning](https://semver.org). The `v1` tag moves to the latest `v1.x.y` release. See [CHANGELOG.md](CHANGELOG.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
