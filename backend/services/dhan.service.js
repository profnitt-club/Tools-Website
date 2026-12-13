const axios = require('axios');
const jwt = require('jsonwebtoken');
const { sql } = require('../config/db');
const { generateTotp } = require('../utils/totp');
const { encrypt, decrypt, getKey } = require('../utils/secretBox');

const DHAN_AUTH_URL = 'https://auth.dhan.co/app/generateAccessToken';
const DHAN_TIMEOUT_MS = 8000;
const WAIT_FOR_REFRESH_MS = 8000;
const POLL_INTERVAL_MS = 500;

// Treat a token as expired slightly early so callers never receive a dying one.
const EXPIRY_MARGIN_SECONDS = 120;
// A refresh that has held the lock this long is assumed to have crashed.
const LOCK_SECONDS = 60;
// After a failure, API requests wait this long before trying Dhan again...
const COOLDOWN_SECONDS = 300;
// ...and stop trying after this many in a row, so a wrong PIN isn't sent repeatedly.
const MAX_FAILURES = 3;

/** The token can't be served right now; the caller should retry later. */
class TokenUnavailableError extends Error {
  constructor(message, retryAfter) {
    super(message);
    this.name = 'TokenUnavailableError';
    this.retryAfter = retryAfter;
  }
}

/** Token generation failed. The message is always safe to log, store and show to admins. */
class TokenGenerationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TokenGenerationError';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getConfig() {
  const names = ['DHAN_CLIENT_ID', 'DHAN_PIN', 'DHAN_TOTP_SECRET'];
  const missing = names.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new TokenGenerationError(`Missing environment variables: ${missing.join(', ')}`);
  }

  const [clientId, pin, totpSecret] = names.map((name) => process.env[name].trim());
  try {
    // Check both before contacting Dhan, so a token is never generated and then lost.
    getKey();
    return { clientId, pin, totp: generateTotp(totpSecret) };
  } catch (err) {
    throw new TokenGenerationError(err.message);
  }
}

/**
 * Describe a Dhan failure without leaking credentials. The PIN and TOTP are sent
 * in the URL, so the raw axios error must never be logged or stored.
 */
function describeFailure({ status, data, code }, { pin, totp }) {
  const detail = [data?.errorCode, data?.errorMessage || data?.message || data?.remarks]
    .filter((part) => typeof part === 'string' && part)
    .join(' ')
    .replaceAll(pin, '[redacted]')
    .replaceAll(totp, '[redacted]')
    .slice(0, 200);

  const prefix = status ? `Dhan responded with HTTP ${status}` : `Could not reach Dhan (${code || 'network error'})`;
  return detail ? `${prefix}: ${detail}` : prefix;
}

function parseExpiry(accessToken, expiryTime) {
  const exp = jwt.decode(accessToken)?.exp;
  if (Number.isFinite(exp)) return new Date(exp * 1000);

  // Dhan's expiryTime has no timezone; it is IST.
  if (typeof expiryTime === 'string') {
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(expiryTime);
    const parsed = new Date(hasZone ? expiryTime : `${expiryTime}+05:30`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

async function requestNewToken() {
  const config = getConfig();
  let res;

  try {
    res = await axios.post(DHAN_AUTH_URL, null, {
      params: { dhanClientId: config.clientId, pin: config.pin, totp: config.totp },
      headers: { Accept: 'application/json' },
      timeout: DHAN_TIMEOUT_MS,
      signal: AbortSignal.timeout(DHAN_TIMEOUT_MS),
      maxRedirects: 0,
    });
  } catch (err) {
    throw new TokenGenerationError(
      describeFailure({ status: err.response?.status, data: err.response?.data, code: err.code }, config)
    );
  }

  const accessToken = res.data?.accessToken;
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new TokenGenerationError(
      `No token returned. ${describeFailure({ status: res.status, data: res.data }, config)}`
    );
  }

  const expiresAt = parseExpiry(accessToken, res.data.expiryTime);
  if (!expiresAt || expiresAt.getTime() <= Date.now() + EXPIRY_MARGIN_SECONDS * 1000) {
    throw new TokenGenerationError('Dhan returned a token with a missing or past expiry.');
  }
  return { accessToken, expiresAt };
}

/**
 * Atomically take the refresh lock if this caller should refresh now. The checks
 * run inside the UPDATE so parallel serverless instances can't both win.
 *
 * - request:  only if the token is expired and we aren't backing off after failures
 * - schedule: only if no token was generated in the last 2 hours
 * - admin:    always
 */
async function acquireLock(mode) {
  const rows = await sql`
    UPDATE dhan_token
    SET refresh_started_at = NOW()
    WHERE id = 1
      AND (refresh_started_at IS NULL
        OR refresh_started_at < NOW() - make_interval(secs => ${LOCK_SECONDS}::int))
      AND CASE ${mode}::text
        WHEN 'admin' THEN true
        WHEN 'schedule' THEN
          generated_at IS NULL
          OR generated_at < NOW() - INTERVAL '2 hours'
          OR expires_at <= NOW() + make_interval(secs => ${EXPIRY_MARGIN_SECONDS}::int)
        WHEN 'request' THEN
          (expires_at IS NULL OR expires_at <= NOW() + make_interval(secs => ${EXPIRY_MARGIN_SECONDS}::int))
          AND failure_count < ${MAX_FAILURES}::int
          AND (last_error_at IS NULL
            OR last_error_at < NOW() - make_interval(secs => ${COOLDOWN_SECONDS}::int))
        ELSE false
      END
    RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Generate and store a new token if `mode` allows it (see acquireLock).
 * Returns true if a token was generated, false if this caller should not refresh.
 */
async function refreshToken(mode) {
  if (!(await acquireLock(mode))) return false;

  try {
    const { accessToken, expiresAt } = await requestNewToken();
    await sql`
      UPDATE dhan_token
      SET token_encrypted = ${encrypt(accessToken)}, expires_at = ${expiresAt.toISOString()}::timestamptz,
          generated_at = NOW(), refresh_started_at = NULL,
          last_error = NULL, last_error_at = NULL, failure_count = 0
      WHERE id = 1
    `;
    console.log(`Dhan token generated (${mode}), expires ${expiresAt.toISOString()}`);
    return true;
  } catch (err) {
    const message = err instanceof TokenGenerationError ? err.message : 'Could not save the new token.';
    console.error(`Dhan token generation failed (${mode}):`, message);
    await sql`
      UPDATE dhan_token
      SET refresh_started_at = NULL, last_error = ${message}, last_error_at = NOW(),
          failure_count = failure_count + 1
      WHERE id = 1
    `;
    throw err;
  }
}

async function readState() {
  const rows = await sql`
    SELECT token_encrypted, expires_at, generated_at, last_error, last_error_at, failure_count,
      COALESCE(expires_at > NOW() + make_interval(secs => ${EXPIRY_MARGIN_SECONDS}::int), false) AS is_valid,
      COALESCE(refresh_started_at >= NOW() - make_interval(secs => ${LOCK_SECONDS}::int), false) AS is_refreshing,
      CEIL(EXTRACT(EPOCH FROM last_error_at - NOW()) + ${COOLDOWN_SECONDS}::int)::int AS cooldown_left
    FROM dhan_token WHERE id = 1
  `;
  if (rows.length === 0) {
    throw new Error('dhan_token row is missing. Run: node scripts/init-db.js');
  }
  return rows[0];
}

function openToken(state) {
  try {
    return {
      clientId: process.env.DHAN_CLIENT_ID?.trim(),
      accessToken: decrypt(state.token_encrypted),
      expiresAt: new Date(state.expires_at).toISOString(),
    };
  } catch {
    console.error('Stored Dhan token could not be decrypted. Was DHAN_TOKEN_ENC_KEY changed?');
    throw new TokenUnavailableError('Dhan token is unavailable. Ask an admin to refresh it.', COOLDOWN_SECONDS);
  }
}

/**
 * Return the current token, generating one if the scheduled refresh was missed.
 */
async function getToken() {
  let state = await readState();
  if (state.is_valid) return openToken(state);

  const deadline = Date.now() + WAIT_FOR_REFRESH_MS;
  try {
    await refreshToken('request');
  } catch (err) {
    if (!(err instanceof TokenGenerationError)) throw err;
  }

  // Either we just refreshed, or another instance is doing it and we wait for that.
  state = await readState();
  while (!state.is_valid && state.is_refreshing && Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    state = await readState();
  }
  if (state.is_valid) return openToken(state);

  if (state.is_refreshing) {
    throw new TokenUnavailableError('A new Dhan token is being generated. Try again shortly.', 5);
  }
  const retryAfter = state.failure_count >= MAX_FAILURES ? COOLDOWN_SECONDS : Math.max(state.cooldown_left ?? 5, 1);
  throw new TokenUnavailableError('Dhan token generation is failing. Contact an admin if this continues.', retryAfter);
}

/** Token health for the admin panel. Never includes the token itself. */
async function getStatus() {
  const state = await readState();
  return {
    isValid: state.is_valid,
    isRefreshing: state.is_refreshing,
    expiresAt: state.expires_at,
    generatedAt: state.generated_at,
    lastError: state.last_error,
    lastErrorAt: state.last_error_at,
    failureCount: state.failure_count,
  };
}

module.exports = {
  getToken,
  getStatus,
  refreshToken,
  parseExpiry,
  TokenUnavailableError,
  TokenGenerationError,
};
