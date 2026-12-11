import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { run } from "../src/main.mjs";
import { getIdToken, getInput, OidcUnavailableError, setSecret } from "../src/runner.mjs";

const AUDIENCE = "https://acme.stackgen.example/tenants/t-1";

/** Parses a $GITHUB_OUTPUT / $GITHUB_ENV file written with heredoc delimiters. */
function parseKeyValueFile(path) {
  const lines = readFileSync(path, "utf8").split("\n");
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^([^<]+)<<(.+)$/.exec(lines[i]);
    if (!m) continue;
    const [, name, delimiter] = m;
    const value = [];
    for (i += 1; lines[i] !== delimiter; i++) value.push(lines[i]);
    out[name] = value.join("\n");
  }
  return out;
}

function actionEnv(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stackgen-auth-"));
  const output = join(dir, "output");
  const env = join(dir, "env");
  writeFileSync(output, "");
  writeFileSync(env, "");
  return {
    GITHUB_OUTPUT: output,
    GITHUB_ENV: env,
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/request?api-version=2.0",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runtime-token",
    "INPUT_TRUST-POLICY-ID": "tp-1",
    INPUT_AUDIENCE: AUDIENCE,
    ...over,
  };
}

/** Fake GitHub OIDC endpoint + StackGen exchange endpoint. */
function fakeFetch({ exchange }) {
  const calls = { oidc: [], exchange: [] };
  const impl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "token.actions.example") {
      calls.oidc.push({ audience: u.searchParams.get("audience"), apiVersion: u.searchParams.get("api-version"), auth: init.headers.Authorization });
      return new Response(JSON.stringify({ value: `oidc-${calls.oidc.length}` }), { status: 200 });
    }
    calls.exchange.push({ url: u.toString(), body: JSON.parse(init.body) });
    return exchange(calls.exchange.length);
  };
  return { impl, calls };
}

function captureStdout(fn) {
  const original = process.stdout.write.bind(process.stdout);
  let text = "";
  process.stdout.write = (chunk) => {
    text += chunk;
    return true;
  };
  return fn().finally(() => {
    process.stdout.write = original;
  }).then((result) => ({ result, text }));
}

describe("getInput", () => {
  it("reads INPUT_<NAME> with hyphens kept and trims", () => {
    assert.equal(getInput("trust-policy-id", { "INPUT_TRUST-POLICY-ID": "  tp  " }), "tp");
    assert.equal(getInput("missing", {}), "");
  });
});

describe("setSecret", () => {
  it("escapes the value so a new line cannot end the mask command", () => {
    let out = "";
    setSecret("a%b\nc", (s) => (out += s));
    assert.equal(out, "::add-mask::a%25b%0Ac\n");
  });
});

describe("getIdToken", () => {
  it("explains the missing id-token permission", async () => {
    await assert.rejects(getIdToken(AUDIENCE, { env: {} }), (err) => {
      assert.ok(err instanceof OidcUnavailableError);
      assert.match(err.message, /id-token: write/);
      assert.match(err.message, /forks/);
      return true;
    });
  });

  it("keeps the runtime query and adds the audience", async () => {
    const { impl, calls } = fakeFetch({ exchange: () => {} });
    const env = actionEnv();
    assert.equal(await getIdToken(AUDIENCE, { env, fetchImpl: impl }), "oidc-1");
    assert.deepEqual(calls.oidc, [{ audience: AUDIENCE, apiVersion: "2.0", auth: "bearer runtime-token" }]);
  });
});

describe("run", () => {
  it("exchanges, masks the token, sets outputs and exports STACKGEN_TOKEN", async () => {
    const env = actionEnv({ INPUT_WORKSPACES: "ws-1, ws-2", "INPUT_TTL-SECONDS": "600" });
    const { impl, calls } = fakeFetch({
      exchange: () =>
        new Response(
          JSON.stringify({
            access_token: "sg-token",
            token_type: "Bearer",
            expires_in: 600,
            expires_at: "2030-01-01T00:10:00Z",
            workspace_ids: ["ws-1", "ws-2"],
            scope: "",
          }),
          { status: 200 },
        ),
    });
    const { result, text } = await captureStdout(() => run({ env, fetchImpl: impl, log: () => {} }));
    assert.equal(result, 0);
    assert.equal(calls.exchange.length, 1);
    assert.equal(calls.exchange[0].url, "https://acme.stackgen.example/appcd/api/v1/auth/workload-identity/token");
    assert.deepEqual(calls.exchange[0].body.workspace_ids, ["ws-1", "ws-2"]);
    assert.equal(calls.exchange[0].body.ttl_seconds, 600);
    assert.match(text, /::add-mask::oidc-1\n/);
    assert.match(text, /::add-mask::sg-token\n/);
    const outputs = parseKeyValueFile(env.GITHUB_OUTPUT);
    assert.equal(outputs.token, "sg-token");
    assert.equal(outputs["expires-at"], "2030-01-01T00:10:00.000Z");
    assert.equal(outputs["expires-in"], "600");
    assert.equal(outputs.workspaces, "ws-1,ws-2");
    assert.deepEqual(parseKeyValueFile(env.GITHUB_ENV), { STACKGEN_TOKEN: "sg-token" });
  });

  it("does not export the token when export-token is false", async () => {
    const env = actionEnv({ "INPUT_EXPORT-TOKEN": "false" });
    const { impl } = fakeFetch({ exchange: () => new Response(JSON.stringify({ access_token: "sg" }), { status: 200 }) });
    const { result } = await captureStdout(() => run({ env, fetchImpl: impl, log: () => {} }));
    assert.equal(result, 0);
    assert.deepEqual(parseKeyValueFile(env.GITHUB_ENV), {});
    assert.equal(parseKeyValueFile(env.GITHUB_OUTPUT).token, "sg");
  });

  it("fails with an annotation and writes nothing when StackGen refuses", async () => {
    const env = actionEnv();
    const { impl } = fakeFetch({
      exchange: () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
    });
    const { result, text } = await captureStdout(() => run({ env, fetchImpl: impl, log: () => {} }));
    assert.equal(result, 1);
    assert.match(text, /::error title=StackGen Auth::StackGen refused the token exchange \(HTTP 400\): invalid_grant/);
    assert.equal(readFileSync(env.GITHUB_OUTPUT, "utf8"), "");
    assert.equal(readFileSync(env.GITHUB_ENV, "utf8"), "");
  });

  it("fails with the permission hint when the job has no id-token permission", async () => {
    const env = actionEnv({ ACTIONS_ID_TOKEN_REQUEST_URL: "", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" });
    const { result, text } = await captureStdout(() => run({ env, log: () => {} }));
    assert.equal(result, 1);
    assert.match(text, /id-token: write/);
  });

  it("refuses an export-token value other than true or false", async () => {
    const env = actionEnv({ "INPUT_EXPORT-TOKEN": "yes" });
    const { result, text } = await captureStdout(() => run({ env, log: () => {} }));
    assert.equal(result, 1);
    assert.match(text, /export-token must be/);
  });

  it("retries a 503 with a fresh OIDC token", async () => {
    const env = actionEnv();
    const { impl, calls } = fakeFetch({
      exchange: (n) =>
        n === 1 ? new Response("", { status: 503 }) : new Response(JSON.stringify({ access_token: "sg" }), { status: 200 }),
    });
    const { result } = await captureStdout(() => run({ env, fetchImpl: impl, sleepImpl: async () => {}, log: () => {} }));
    assert.equal(result, 0);
    assert.deepEqual(calls.exchange.map((c) => c.body.subject_token), ["oidc-1", "oidc-2"]);
  });
});
