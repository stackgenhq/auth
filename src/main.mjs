import { exchangeWithRetry, expiresAt, resolveConfig } from "./exchange.mjs";
import * as runner from "./runner.mjs";

/** Reads the action inputs. */
export function readInputs(env = process.env) {
  return {
    trustPolicyId: runner.getInput("trust-policy-id", env),
    audience: runner.getInput("audience", env),
    stackgenUrl: runner.getInput("stackgen-url", env),
    workspaces: runner.getInput("workspaces", env),
    permissions: runner.getInput("permissions", env),
    ttlSeconds: runner.getInput("ttl-seconds", env),
    exportToken: runner.getInput("export-token", env) || "true",
    retries: runner.getInput("retries", env),
  };
}

/** Runs the action. Returns the exit code. */
export async function run({ env = process.env, fetchImpl = fetch, sleepImpl, log = runner.info } = {}) {
  try {
    const inputs = readInputs(env);
    if (!["true", "false"].includes(inputs.exportToken)) {
      throw new Error('export-token must be "true" or "false"');
    }
    const config = resolveConfig(inputs, env);

    const getSubjectToken = async () => {
      const token = await runner.getIdToken(config.audience, { env, fetchImpl });
      runner.setSecret(token);
      return token;
    };

    log(`Exchanging the GitHub OIDC token with StackGen (${new URL(config.exchangeUrl).origin}).`);
    const response = await exchangeWithRetry(config, getSubjectToken, {
      fetchImpl,
      log: runner.warning,
      ...(sleepImpl ? { sleepImpl } : {}),
    });

    const token = response.access_token;
    runner.setSecret(token);

    const workspaces = Array.isArray(response.workspace_ids) ? response.workspace_ids.join(",") : "";
    const permissions = typeof response.scope === "string" ? response.scope : "";
    const expiry = expiresAt(response);

    runner.setOutput("token", token, env);
    runner.setOutput("expires-at", expiry, env);
    runner.setOutput("expires-in", response.expires_in ?? "", env);
    runner.setOutput("workspaces", workspaces, env);
    runner.setOutput("permissions", permissions, env);
    if (inputs.exportToken === "true") runner.exportVariable("STACKGEN_TOKEN", token, env);

    log(
      `Got a StackGen token${expiry ? ` that expires at ${expiry}` : ""}` +
        `${workspaces ? ` for workspaces ${workspaces}` : ""}.` +
        `${inputs.exportToken === "true" ? " STACKGEN_TOKEN is set for later steps." : ""}`,
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(`::error title=StackGen Auth::${runner.escapeCommandValue(message)}\n`);
    return 1;
  }
}
