import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EXCHANGE_PATH,
  ExchangeError,
  exchangeBody,
  exchangeOnce,
  exchangeWithRetry,
  expiresAt,
  resolveConfig,
  splitList,
} from "../src/exchange.mjs";

const AUDIENCE = "https://acme.stackgen.example/tenants/00000000-0000-0000-0000-000000000001";
const base = (over = {}) => ({ trustPolicyId: "tp-1", audience: AUDIENCE, ...over });

function jsonResponse(status, body, headers = {}) {
  return new Response(body === undefined ? "" : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("splitList", () => {
  it("splits on commas, spaces and new lines and drops empties and repeats", () => {
    assert.deepEqual(splitList(" a, b\nc  a,,\n"), ["a", "b", "c"]);
    assert.deepEqual(splitList(""), []);
    assert.deepEqual(splitList(undefined), []);
  });
});

describe("resolveConfig", () => {
  it("requires trust-policy-id and audience", () => {
    assert.throws(() => resolveConfig({ audience: AUDIENCE }, {}), /trust-policy-id is required/);
    assert.throws(() => resolveConfig({ trustPolicyId: "tp" }, {}), /audience is required/);
  });

  it("defaults the StackGen URL to the audience origin", () => {
    const config = resolveConfig(base(), {});
    assert.equal(config.exchangeUrl, `https://acme.stackgen.example${EXCHANGE_PATH}`);
  });

  it("prefers stackgen-url, then STACKGEN_URL", () => {
    const env = { STACKGEN_URL: "https://env.example/" };
    assert.equal(resolveConfig(base(), env).exchangeUrl, `https://env.example${EXCHANGE_PATH}`);
    assert.equal(
      resolveConfig(base({ stackgenUrl: "https://input.example/sub/" }), env).exchangeUrl,
      `https://input.example/sub${EXCHANGE_PATH}`,
    );
  });

  it("refuses plain http except on loopback, and URLs with credentials", () => {
    assert.throws(() => resolveConfig(base({ stackgenUrl: "http://acme.example" }), {}), /must use https/);
    assert.throws(() => resolveConfig(base({ audience: "http://acme.example/tenants/x" }), {}), /must use https/);
    assert.throws(() => resolveConfig(base({ stackgenUrl: "https://u:p@acme.example" }), {}), /credentials/);
    assert.throws(() => resolveConfig(base({ stackgenUrl: "not a url" }), {}), /not a valid URL/);
    const local = resolveConfig(base({ stackgenUrl: "http://127.0.0.1:8080" }), {});
    assert.equal(local.exchangeUrl, `http://127.0.0.1:8080${EXCHANGE_PATH}`);
  });

  it("checks ttl-seconds and retries", () => {
    assert.equal(resolveConfig(base({ ttlSeconds: "60" }), {}).ttlSeconds, 60);
    assert.equal(resolveConfig(base({ ttlSeconds: "3600" }), {}).ttlSeconds, 3600);
    assert.throws(() => resolveConfig(base({ ttlSeconds: "59" }), {}), /between 60 and 3600/);
    assert.throws(() => resolveConfig(base({ ttlSeconds: "3601" }), {}), /between 60 and 3600/);
    assert.throws(() => resolveConfig(base({ ttlSeconds: "1.5" }), {}), /whole number/);
    assert.equal(resolveConfig(base(), {}).retries, 3);
    assert.equal(resolveConfig(base({ retries: "0" }), {}).retries, 0);
    assert.throws(() => resolveConfig(base({ retries: "11" }), {}), /retries/);
    assert.throws(() => resolveConfig(base({ retries: "-1" }), {}), /retries/);
  });
});

describe("exchangeBody", () => {
  it("sends only the required fields by default", () => {
    const body = exchangeBody(resolveConfig(base(), {}), "oidc");
    assert.deepEqual(body, {
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      subject_token: "oidc",
      trust_policy_id: "tp-1",
    });
  });

  it("adds the narrowing fields when set", () => {
    const config = resolveConfig(
      base({ workspaces: "ws-1,ws-2", permissions: "read write", ttlSeconds: "300" }),
      {},
    );
    const body = exchangeBody(config, "oidc");
    assert.deepEqual(body.workspace_ids, ["ws-1", "ws-2"]);
    assert.equal(body.scope, "read write");
    assert.equal(body.ttl_seconds, 300);
  });
});

describe("exchangeOnce", () => {
  const config = resolveConfig(base(), {});

  it("returns the success body", async () => {
    const fetchImpl = async (url, init) => {
      assert.equal(url, config.exchangeUrl);
      assert.equal(init.method, "POST");
      assert.equal(JSON.parse(init.body).subject_token, "oidc");
      return jsonResponse(200, { access_token: "sg", expires_in: 900 });
    };
    const res = await exchangeOnce(config, "oidc", { fetchImpl });
    assert.equal(res.access_token, "sg");
  });

  it("names the RFC 6749 error and does not retry a refusal", async () => {
    const fetchImpl = async () =>
      jsonResponse(400, { error: "invalid_grant", error_description: "the trust policy denied the token" });
    await assert.rejects(exchangeOnce(config, "oidc", { fetchImpl }), (err) => {
      assert.ok(err instanceof ExchangeError);
      assert.equal(err.retryable, false);
      assert.match(err.message, /HTTP 400\): invalid_grant: the trust policy denied the token/);
      assert.match(err.message, /exchange log/);
      assert.doesNotMatch(err.message, /oidc/);
      return true;
    });
  });

  it("marks 5xx, 429 and network errors retryable", async () => {
    for (const status of [429, 500, 502, 503, 504]) {
      await assert.rejects(exchangeOnce(config, "t", { fetchImpl: async () => jsonResponse(status, {}) }), (err) =>
        err.retryable === true,
      );
    }
    await assert.rejects(
      exchangeOnce(config, "t", {
        fetchImpl: async () => {
          throw new TypeError("fetch failed");
        },
      }),
      (err) => err.retryable === true && /Could not reach StackGen/.test(err.message),
    );
  });

  it("rejects a 200 without an access_token, and a non-JSON body", async () => {
    await assert.rejects(exchangeOnce(config, "t", { fetchImpl: async () => jsonResponse(200, {}) }), /without an access_token/);
    await assert.rejects(
      exchangeOnce(config, "t", { fetchImpl: async () => new Response("<html>bad gateway</html>", { status: 502 }) }),
      /HTTP 502\): no error details/,
    );
  });
});

describe("exchangeWithRetry", () => {
  it("uses a fresh OIDC token for every attempt and honours Retry-After", async () => {
    const config = resolveConfig(base({ retries: "2" }), {});
    const seen = [];
    const sleeps = [];
    let n = 0;
    const responses = [
      () => jsonResponse(503, { error: "temporarily_unavailable" }),
      () => jsonResponse(429, {}, { "retry-after": "7" }),
      () => jsonResponse(200, { access_token: "sg" }),
    ];
    const fetchImpl = async (_url, init) => {
      seen.push(JSON.parse(init.body).subject_token);
      return responses[seen.length - 1]();
    };
    const res = await exchangeWithRetry(config, async () => `oidc-${++n}`, {
      fetchImpl,
      sleepImpl: async (ms) => sleeps.push(ms),
      baseDelayMs: 100,
    });
    assert.equal(res.access_token, "sg");
    assert.deepEqual(seen, ["oidc-1", "oidc-2", "oidc-3"]);
    assert.deepEqual(sleeps, [100, 7000]);
  });

  it("stops after the configured retries", async () => {
    const config = resolveConfig(base({ retries: "1" }), {});
    let calls = 0;
    await assert.rejects(
      exchangeWithRetry(config, async () => "t", {
        fetchImpl: async () => {
          calls += 1;
          return jsonResponse(502, {});
        },
        sleepImpl: async () => {},
      }),
      /HTTP 502/,
    );
    assert.equal(calls, 2);
  });

  it("does not retry a refusal", async () => {
    const config = resolveConfig(base(), {});
    let calls = 0;
    await assert.rejects(
      exchangeWithRetry(config, async () => "t", {
        fetchImpl: async () => {
          calls += 1;
          return jsonResponse(403, { error: "invalid_target" });
        },
        sleepImpl: async () => {},
      }),
      /invalid_target/,
    );
    assert.equal(calls, 1);
  });
});

describe("expiresAt", () => {
  it("prefers expires_at, then expires_in", () => {
    assert.equal(expiresAt({ expires_at: "2030-01-01T00:00:00Z", expires_in: 5 }), "2030-01-01T00:00:00.000Z");
    assert.equal(expiresAt({ expires_in: 60 }, Date.parse("2030-01-01T00:00:00Z")), "2030-01-01T00:01:00.000Z");
    assert.equal(expiresAt({}), "");
  });
});
