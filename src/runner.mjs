// Minimal GitHub Actions runner interface: inputs, outputs, environment
// files, masking and the OIDC token request. No dependencies, so the action
// runs straight from the repository without a bundled dist/.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

/** Reads an input the way @actions/core does: INPUT_<NAME>, trimmed. */
export function getInput(name, env = process.env) {
  const key = `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
  return (env[key] ?? "").trim();
}

/** Escapes a workflow command value (%, CR, LF), as the runner expects. */
export function escapeCommandValue(value) {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Tells the runner to hide `value` in every later log line. */
export function setSecret(value, write = (s) => process.stdout.write(s)) {
  if (value) write(`::add-mask::${escapeCommandValue(value)}\n`);
}

function appendKeyValue(file, name, value) {
  const delimiter = `ghadelimiter_${randomUUID()}`;
  const text = String(value);
  if (name.includes(delimiter) || text.includes(delimiter)) {
    throw new Error(`refusing to write ${name}: the value contains the file delimiter`);
  }
  appendFileSync(file, `${name}<<${delimiter}\n${text}\n${delimiter}\n`, { encoding: "utf8" });
}

/** Sets a step output through $GITHUB_OUTPUT. */
export function setOutput(name, value, env = process.env) {
  if (!env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is not set: run this inside GitHub Actions");
  appendKeyValue(env.GITHUB_OUTPUT, name, value);
}

/** Sets an environment variable for later steps through $GITHUB_ENV. */
export function exportVariable(name, value, env = process.env) {
  if (!env.GITHUB_ENV) throw new Error("GITHUB_ENV is not set: run this inside GitHub Actions");
  appendKeyValue(env.GITHUB_ENV, name, value);
}

export function info(message) {
  process.stdout.write(`${message}\n`);
}

export function warning(message) {
  process.stdout.write(`::warning::${escapeCommandValue(message)}\n`);
}

/** Thrown when GitHub cannot issue an OIDC token for this job. */
export class OidcUnavailableError extends Error {}

/**
 * Requests a GitHub OIDC token for `audience`. GitHub sets the two request
 * variables only when the job has `permissions: id-token: write`.
 */
export async function getIdToken(audience, { env = process.env, fetchImpl = fetch } = {}) {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) {
    throw new OidcUnavailableError(
      "GitHub did not provide an OIDC token to this job. Add `permissions: id-token: write` " +
        "to the workflow or job. Runs for pull requests from forks, and runs started by " +
        "Dependabot, do not receive OIDC tokens.",
    );
  }
  const url = new URL(requestUrl);
  url.searchParams.set("audience", audience);
  const res = await fetchImpl(url, {
    headers: { Authorization: `bearer ${requestToken}`, Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`GitHub refused the OIDC token request: HTTP ${res.status}`);
  }
  const body = await res.json().catch(() => ({}));
  if (typeof body.value !== "string" || body.value === "") {
    throw new Error("GitHub returned an OIDC token response without a token");
  }
  return body.value;
}
