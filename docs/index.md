# StackGen Auth

Sign in to [StackGen](https://docs.stackgen.com/) from GitHub Actions without storing a key. StackGen Auth (`stackgenhq/auth`) trades the job's GitHub OIDC token for a short-lived StackGen token using workload identity federation.

- No StackGen secret in GitHub.
- Tokens last one hour at most.
- Every exchange, allowed or denied, is recorded in StackGen.

## Why keyless

A personal access token in GitHub secrets works until someone leaves, it leaks in a log, or it outlives the pipeline it was made for. Federation removes the key:

1. **Nothing long-lived in GitHub.** The trust policy ID and audience are plain variables. Neither grants access on its own.
2. **Access tied to the run, not a person.** StackGen checks which repository, branch, environment and workflow asked.
3. **Least privilege per job.** The token reaches only the policy's workspaces and permissions, and a job can narrow it further.

## How it works

1. The action asks GitHub for an OIDC token for your StackGen audience. GitHub signs it with claims about the run: repository and owner IDs, ref, event, workflow file, environment and run ID.
2. The action sends that token to your StackGen URL under a **trust policy** (RFC 8693 token exchange).
3. StackGen verifies the signature, issuer, audience, expiry and single use, then matches the policy's conditions. If they match, it returns a token for the policy's **service account**, limited to the policy's workspaces and permissions and to at most one hour.
4. The action masks the token and exports it as `STACKGEN_TOKEN`.

## Set up StackGen

You need to be an organization admin in StackGen.

1. Create a **service account** for the pipeline and give it a role in the workspaces it works in. See [Roles and access](https://docs.stackgen.com/platform/settings/roles-and-access).
2. Add the GitHub Actions **workload identity provider** (issuer `https://token.actions.githubusercontent.com`) in [organization settings](https://docs.stackgen.com/platform/settings/organization).
3. Create a **trust policy** that maps your repository to the service account. The GitHub preset requires the repository's immutable `repository_id` and `repository_owner_id`, plus at least one of `ref`, `environment` or `job_workflow_ref`.
4. Copy the trust policy ID and the audience, and save them as GitHub Actions **variables** (not secrets) named `STACKGEN_TRUST_POLICY_ID` and `STACKGEN_AUDIENCE`.

## Quick start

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

`@v1` moves to each compatible `v1.x.y` release. Pin a full commit SHA, such as `stackgenhq/auth@<sha> # v1.0.0`, if your policy requires it. See [Get started with the StackGen API](https://docs.stackgen.com/platform/1/settings/api/get-started-with-apis) for what to call next.

## Recipes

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

### Use the output instead of the environment variable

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

### Jobs longer than an hour

There is no refresh token. Run the action again before the token expires: each run gets a fresh OIDC token and overwrites `STACKGEN_TOKEN` for the steps after it. The `expires-at` output tells you when the current token ends.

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

## Security

- No long-lived credential is stored in GitHub. The OIDC token is valid for minutes, can be exchanged once, and only for the audience you configured.
- Both the OIDC token and the StackGen token are masked before they can reach a log.
- The action has no runtime dependencies and ships its source as is, with no bundled `dist/`.
- GitHub gives no OIDC token to fork pull requests or Dependabot runs. StackGen refuses `pull_request_target` runs unless the trust policy opts in.

Report vulnerabilities as described in [SECURITY.md](https://github.com/stackgenhq/auth/blob/main/SECURITY.md).

## Troubleshooting

| Message | What to check |
| --- | --- |
| `GitHub did not provide an OIDC token to this job` | Add `permissions: id-token: write` to the workflow or job. Fork pull requests and Dependabot runs never get one. |
| `StackGen refused the token exchange (HTTP 400): invalid_grant` | The token did not satisfy the trust policy. The policy's exchange log in StackGen names the failed check. |
| `StackGen refused the token exchange (HTTP 400): invalid_target` | `workspaces` or `permissions` asked for something the trust policy does not grant. |
| `Could not reach StackGen` | The runner cannot reach `stackgen-url`. Check the URL and the runner's network access. |

## Links

- [StackGen documentation](https://docs.stackgen.com/)
- [Repository](https://github.com/stackgenhq/auth)
- [Changelog](https://github.com/stackgenhq/auth/blob/main/CHANGELOG.md)
- [Issues](https://github.com/stackgenhq/auth/issues)
