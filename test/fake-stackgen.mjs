// Local stand-in for the StackGen exchange endpoint, used by the self-test
// workflow. It verifies that the subject token is a genuine GitHub Actions
// OIDC token for the expected audience (RS256 signature against GitHub's
// published keys, issuer, audience, expiry, single use) and answers with a
// fake StackGen token. It never prints the tokens.
//
// Usage: node test/fake-stackgen.mjs <port> <audience>
import { createPublicKey, verify } from "node:crypto";
import { createServer } from "node:http";

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const [port, audience] = process.argv.slice(2);
if (!port || !audience) {
  console.error("usage: node test/fake-stackgen.mjs <port> <audience>");
  process.exit(2);
}

const used = new Set();
let keys;

async function githubKeys() {
  if (!keys) {
    const config = await (await fetch(`${GITHUB_ISSUER}/.well-known/openid-configuration`)).json();
    keys = (await (await fetch(config.jwks_uri)).json()).keys;
  }
  return keys;
}

async function verifyGithubToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (header.alg !== "RS256") throw new Error(`unexpected alg ${header.alg}`);
  const jwk = (await githubKeys()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("unknown signing key");
  const ok = verify(
    "sha256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(parts[2], "base64url"),
  );
  if (!ok) throw new Error("bad signature");
  if (claims.iss !== GITHUB_ISSUER) throw new Error("issuer mismatch");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(audience)) throw new Error("audience mismatch");
  if (claims.exp * 1000 < Date.now() - 60_000) throw new Error("token expired");
  if (used.has(claims.jti)) throw new Error("token replayed");
  used.add(claims.jti);
  return claims;
}

createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", async () => {
    const reply = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.method !== "POST" || req.url !== "/appcd/api/v1/auth/workload-identity/token") {
      return reply(404, { error: "not_found" });
    }
    try {
      const request = JSON.parse(body);
      if (request.grant_type !== "urn:ietf:params:oauth:grant-type:token-exchange") throw new Error("bad grant_type");
      if (request.trust_policy_id !== "self-test-policy") throw new Error("bad trust_policy_id");
      const claims = await verifyGithubToken(request.subject_token);
      console.log(`exchange ok: repository=${claims.repository} event=${claims.event_name} run=${claims.run_id}`);
      reply(200, {
        access_token: `fake-stackgen-token-${claims.run_id}-${claims.jti}`,
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 300,
        workspace_ids: request.workspace_ids ?? ["self-test-workspace"],
      });
    } catch (err) {
      console.log(`exchange refused: ${err.message}`);
      reply(400, { error: "invalid_grant", error_description: err.message });
    }
  });
}).listen(Number(port), "127.0.0.1", () => console.log(`fake StackGen listening on 127.0.0.1:${port}`));
