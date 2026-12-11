// RFC 8693 token exchange against StackGen.

export const EXCHANGE_PATH = "/appcd/api/v1/auth/workload-identity/token";
export const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange";
export const SUBJECT_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:jwt";

export const MIN_TTL_SECONDS = 60;
export const MAX_TTL_SECONDS = 3600;

/** A failed exchange. `retryable` is true for network errors, 429 and 5xx. */
export class ExchangeError extends Error {
  constructor(message, { status, retryable, retryAfterMs } = {}) {
    super(message);
    this.status = status;
    this.retryable = Boolean(retryable);
    this.retryAfterMs = retryAfterMs;
  }
}

/** Splits a list input on commas, spaces and new lines, dropping empties and repeats. */
export function splitList(value) {
  return [...new Set(String(value ?? "").split(/[\s,]+/).filter(Boolean))];
}

function isLoopback(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** Parses a URL input. https only; plain http is allowed for loopback so the action can be tested. */
export function parseBaseUrl(value, inputName) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${inputName} is not a valid URL`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new Error(`${inputName} must use https`);
  }
  if (url.username || url.password) {
    throw new Error(`${inputName} must not contain credentials`);
  }
  return url;
}

/** Validates the inputs and resolves where to send the exchange. */
export function resolveConfig(inputs, env = process.env) {
  const trustPolicyId = inputs.trustPolicyId;
  if (!trustPolicyId) throw new Error("trust-policy-id is required");
  if (!inputs.audience) throw new Error("audience is required");
  const audienceUrl = parseBaseUrl(inputs.audience, "audience");

  const rawBase = inputs.stackgenUrl || (env.STACKGEN_URL ?? "").trim() || audienceUrl.origin;
  const base = parseBaseUrl(rawBase, inputs.stackgenUrl ? "stackgen-url" : "STACKGEN_URL");
  const prefix = base.pathname.replace(/\/+$/, "");
  const exchangeUrl = `${base.origin}${prefix}${EXCHANGE_PATH}`;

  let ttlSeconds;
  if (inputs.ttlSeconds) {
    if (!/^\d+$/.test(inputs.ttlSeconds)) throw new Error("ttl-seconds must be a whole number of seconds");
    ttlSeconds = Number(inputs.ttlSeconds);
    if (ttlSeconds < MIN_TTL_SECONDS || ttlSeconds > MAX_TTL_SECONDS) {
      throw new Error(`ttl-seconds must be between ${MIN_TTL_SECONDS} and ${MAX_TTL_SECONDS}`);
    }
  }

  const retriesText = inputs.retries || "3";
  if (!/^\d+$/.test(retriesText) || Number(retriesText) > 10) {
    throw new Error("retries must be a whole number from 0 to 10");
  }

  return {
    exchangeUrl,
    audience: inputs.audience,
    trustPolicyId,
    workspaceIds: splitList(inputs.workspaces),
    permissions: splitList(inputs.permissions),
    ttlSeconds,
    retries: Number(retriesText),
  };
}

/** The exchange request body. Optional narrowing fields are sent only when set. */
export function exchangeBody(config, subjectToken) {
  const body = {
    grant_type: GRANT_TYPE,
    subject_token_type: SUBJECT_TOKEN_TYPE,
    subject_token: subjectToken,
    trust_policy_id: config.trustPolicyId,
  };
  if (config.workspaceIds.length > 0) body.workspace_ids = config.workspaceIds;
  if (config.permissions.length > 0) body.scope = config.permissions.join(" ");
  if (config.ttlSeconds !== undefined) body.ttl_seconds = config.ttlSeconds;
  return body;
}

function retryAfterMs(header) {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 60) * 1000;
  const date = Date.parse(header);
  if (Number.isNaN(date)) return undefined;
  return Math.min(Math.max(date - Date.now(), 0), 60_000);
}

/** Describes a refusal without echoing anything token-like back into the log. */
function describeRefusal(status, body) {
  const error = typeof body?.error === "string" ? body.error : "";
  const description = typeof body?.error_description === "string" ? body.error_description : "";
  const detail = [error, description].filter(Boolean).join(": ") || "no error details";
  const hint =
    status === 400 || status === 401 || status === 403
      ? " The trust policy's exchange log in StackGen shows which check failed."
      : "";
  return `StackGen refused the token exchange (HTTP ${status}): ${detail}.${hint}`;
}

/** Sends one exchange. Resolves with the parsed success body or throws ExchangeError. */
export async function exchangeOnce(config, subjectToken, { fetchImpl = fetch, timeoutMs = 30_000 } = {}) {
  let res;
  try {
    res = await fetchImpl(config.exchangeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(exchangeBody(config, subjectToken)),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ExchangeError(`Could not reach StackGen at ${new URL(config.exchangeUrl).origin}: ${reason}`, {
      retryable: true,
    });
  }

  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (res.ok) {
    if (!body || typeof body.access_token !== "string" || body.access_token === "") {
      throw new ExchangeError("StackGen answered the exchange without an access_token", { status: res.status });
    }
    return body;
  }
  const retryable = res.status === 429 || res.status >= 500;
  throw new ExchangeError(describeRefusal(res.status, body), {
    status: res.status,
    retryable,
    retryAfterMs: retryable ? retryAfterMs(res.headers.get("retry-after")) : undefined,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Exchanges with retries. Every attempt requests a fresh OIDC token: an OIDC
 * token can be exchanged once, and a request that failed in transit may
 * already have used it.
 */
export async function exchangeWithRetry(config, getSubjectToken, {
  fetchImpl = fetch,
  sleepImpl = sleep,
  baseDelayMs = 2000,
  log = () => {},
} = {}) {
  let attempt = 0;
  for (;;) {
    const subjectToken = await getSubjectToken();
    try {
      return await exchangeOnce(config, subjectToken, { fetchImpl });
    } catch (err) {
      if (!(err instanceof ExchangeError) || !err.retryable || attempt >= config.retries) throw err;
      const delay = err.retryAfterMs ?? baseDelayMs * 2 ** attempt;
      attempt += 1;
      log(`${err.message} Retrying in ${Math.round(delay / 1000)}s (attempt ${attempt + 1} of ${config.retries + 1}).`);
      await sleepImpl(delay);
    }
  }
}

/** When the token expires, as RFC 3339. Prefers the server's expires_at. */
export function expiresAt(response, now = Date.now()) {
  if (typeof response.expires_at === "string" && !Number.isNaN(Date.parse(response.expires_at))) {
    return new Date(Date.parse(response.expires_at)).toISOString();
  }
  if (typeof response.expires_in === "number") {
    return new Date(now + response.expires_in * 1000).toISOString();
  }
  return "";
}
