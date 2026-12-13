/**
 * End-to-end tests of /api/dhan through the real Express app.
 * The Neon driver is replaced by an in-memory Postgres and axios.post by a fake
 * Dhan, so these never touch the real database or account.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const axios = require('axios');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
  VERCEL: '1', // makes server.js export the app instead of listening
  JWT_SECRET: 'test-jwt-secret',
  CRON_SECRET: 'test-cron-secret',
  DHAN_CLIENT_ID: '1000000001',
  DHAN_PIN: '918273',
  DHAN_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  DHAN_TOKEN_ENC_KEY: 'a'.repeat(64),
});

const db = new PGlite();
const fakeNeon = async (strings, ...values) => {
  const text = strings.reduce((out, part, i) => `${out}$${i}${part}`);
  return (await db.query(text, values)).rows;
};
const neonPath = require.resolve('@neondatabase/serverless');
require.cache[neonPath] = { id: neonPath, filename: neonPath, loaded: true, exports: { neon: () => fakeNeon } };

const { initDB } = require('../config/db');
const { parseExpiry } = require('../services/dhan.service');
const app = require('../server');

const HOUR = 3600;
const adminHeaders = {
  Authorization: `Bearer ${jwt.sign({ id: 1, username: 'core' }, process.env.JWT_SECRET)}`,
  'Content-Type': 'application/json',
};
const cronHeaders = { Authorization: `Bearer ${process.env.CRON_SECRET}` };

let base;
let server;
let apiKey;
let dhanCalls;
let dhanReply;
let logs;

const makeToken = (seconds = 24 * HOUR) =>
  jwt.sign({ iss: 'dhan', n: dhanCalls.length, exp: Math.floor(Date.now() / 1000) + seconds }, 'dhan');

const call = async (path, options) => {
  const res = await fetch(`${base}/api/dhan${path}`, options);
  return { status: res.status, headers: res.headers, body: await res.json() };
};
const getToken = (key = apiKey) => call('/token', { headers: { 'x-api-key': key } });
const issueKey = (name) => call('/keys', { method: 'POST', headers: adminHeaders, body: JSON.stringify({ name }) });

const failWith = (status, data) => () => {
  const err = new Error('Request failed');
  err.config = { params: { pin: process.env.DHAN_PIN } };
  err.response = { status, data };
  throw err;
};

test.before(async () => {
  await initDB();
  await initDB(); // must be safe to run twice
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await db.close();
});

test.beforeEach(async (t) => {
  await db.exec(`
    DELETE FROM dhan_api_keys;
    DELETE FROM dhan_token;
    INSERT INTO dhan_token (id) VALUES (1);
  `);
  dhanCalls = [];
  dhanReply = () => ({ status: 200, data: { accessToken: makeToken() } });
  t.mock.method(axios, 'post', async (url, body, options) => {
    dhanCalls.push({ url, ...options });
    await new Promise((resolve) => setTimeout(resolve, 50));
    return dhanReply();
  });
  logs = [];
  for (const level of ['log', 'error']) {
    t.mock.method(console, level, (...args) => logs.push(args.map(String).join(' ')));
  }
  apiKey = (await issueKey('test project')).body.key;
});

test('token endpoint requires a valid, unrevoked key', async () => {
  assert.equal((await call('/token')).status, 401);
  assert.equal((await getToken('pn_dhan_wrong')).status, 401);
  assert.equal((await call('/token', { headers: adminHeaders })).status, 401);
  assert.equal(dhanCalls.length, 0);

  const ok = await getToken();
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(ok.body), ['clientId', 'accessToken', 'expiresAt']);
  assert.equal(ok.body.clientId, '1000000001');
  assert.equal(Date.parse(ok.body.expiresAt), jwt.decode(ok.body.accessToken).exp * 1000);

  const [{ id }] = (await call('/keys', { headers: adminHeaders })).body;
  const revoke = () => call(`/keys/${id}`, { method: 'DELETE', headers: adminHeaders });
  assert.equal((await revoke()).status, 200);
  assert.equal((await getToken()).status, 401);
  assert.equal((await revoke()).status, 404);
});

test('sends the documented request to Dhan and stores the token encrypted', async () => {
  const { body } = await getToken();
  const [request] = dhanCalls;
  assert.equal(request.url, 'https://auth.dhan.co/app/generateAccessToken');
  assert.equal(request.params.dhanClientId, '1000000001');
  assert.equal(request.params.pin, '918273');
  assert.match(request.params.totp, /^\d{6}$/);

  const { rows } = await db.query('SELECT * FROM dhan_token');
  assert.ok(!JSON.stringify(rows).includes(body.accessToken));
});

test('parallel requests cause exactly one Dhan call', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, () => getToken()));
  assert.deepEqual(results.map((r) => r.status), Array(10).fill(200));
  assert.equal(new Set(results.map((r) => r.body.accessToken)).size, 1);
  assert.equal(dhanCalls.length, 1);
});

test('a valid token is reused and an expired one is replaced', async () => {
  const first = (await getToken()).body.accessToken;
  assert.equal((await getToken()).body.accessToken, first);
  assert.equal(dhanCalls.length, 1);

  await db.exec(`UPDATE dhan_token SET expires_at = NOW() + INTERVAL '30 seconds'`);
  assert.notEqual((await getToken()).body.accessToken, first);
  assert.equal(dhanCalls.length, 2);
});

test('failures back off, then stop until an admin refreshes', async () => {
  dhanReply = failWith(401, { errorCode: 'DH-901', errorMessage: 'Invalid PIN' });

  const failed = await getToken();
  assert.equal(failed.status, 503);
  const retryAfter = Number(failed.headers.get('retry-after'));
  assert.ok(retryAfter > 290 && retryAfter <= 300, `retry-after was ${retryAfter}`);
  await getToken();
  assert.equal(dhanCalls.length, 1, 'cooldown should stop a second attempt');

  const endCooldown = () => db.exec(`UPDATE dhan_token SET last_error_at = NOW() - INTERVAL '6 minutes'`);
  for (let i = 0; i < 4; i++) {
    await endCooldown();
    assert.equal((await getToken()).status, 503);
  }
  assert.equal(dhanCalls.length, 3, 'requests should stop after 3 failures');

  dhanReply = () => ({ status: 200, data: { accessToken: makeToken() } });
  const refreshed = await call('/refresh', { method: 'POST', headers: adminHeaders });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.isValid, true);
  assert.equal(refreshed.body.failureCount, 0);
  assert.equal(refreshed.body.lastError, null);
  assert.equal((await getToken()).status, 200);
});

test('a failed refresh keeps the existing valid token', async () => {
  const first = (await getToken()).body.accessToken;
  dhanReply = failWith(500, {});
  assert.equal((await call('/refresh', { method: 'POST', headers: adminHeaders })).status, 502);
  assert.equal((await getToken()).body.accessToken, first);
});

test('credentials never reach logs, the database or responses', async () => {
  dhanReply = () => {
    const { pin, totp } = dhanCalls.at(-1).params;
    return failWith(400, { message: `Bad pin ${pin} or totp ${totp}` })();
  };
  const refresh = await call('/refresh', { method: 'POST', headers: adminHeaders });
  const status = await call('/status', { headers: adminHeaders });
  const { rows } = await db.query('SELECT * FROM dhan_token');

  const everything = JSON.stringify([logs, rows, refresh.body, status.body]);
  assert.match(everything, /Bad pin \[redacted\] or totp \[redacted\]/);
  assert.ok(!everything.includes(process.env.DHAN_PIN));
  assert.ok(!everything.includes(dhanCalls[0].params.totp));
  assert.ok(!everything.includes(process.env.DHAN_TOTP_SECRET));
});

test('rejects unusable Dhan responses', async () => {
  const refresh = () => call('/refresh', { method: 'POST', headers: adminHeaders });

  dhanReply = () => ({ status: 200, data: { status: 'error', message: 'Invalid TOTP' } });
  const noToken = await refresh();
  assert.equal(noToken.status, 502);
  assert.match(noToken.body.error, /Invalid TOTP/);

  dhanReply = () => ({ status: 200, data: { accessToken: makeToken(-10) } });
  assert.equal((await refresh()).status, 502);
});

test('missing configuration is reported without calling Dhan', async (t) => {
  const pin = process.env.DHAN_PIN;
  t.after(() => { process.env.DHAN_PIN = pin; });
  process.env.DHAN_PIN = '';
  const res = await call('/refresh', { method: 'POST', headers: adminHeaders });
  assert.equal(res.status, 502);
  assert.match(res.body.error, /DHAN_PIN/);
  assert.equal(dhanCalls.length, 0);
});

test('schedule endpoint checks its secret and skips a recent token', async (t) => {
  assert.equal((await call('/cron/refresh')).status, 401);
  assert.equal((await call('/cron/refresh', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await call('/cron/refresh', { headers: adminHeaders })).status, 401);

  const run = () => call('/cron/refresh', { headers: cronHeaders });
  assert.deepEqual((await run()).body, { refreshed: true });
  assert.deepEqual((await run()).body, { refreshed: false });
  await db.exec(`UPDATE dhan_token SET generated_at = NOW() - INTERVAL '23 hours'`);
  assert.deepEqual((await run()).body, { refreshed: true });
  assert.equal(dhanCalls.length, 2);

  t.after(() => { process.env.CRON_SECRET = 'test-cron-secret'; });
  delete process.env.CRON_SECRET;
  assert.equal((await call('/cron/refresh', { headers: { Authorization: 'Bearer undefined' } })).status, 401);
});

test('a running refresh blocks others, and a crashed one is recovered', async () => {
  await db.exec('UPDATE dhan_token SET refresh_started_at = NOW()');
  assert.equal((await call('/refresh', { method: 'POST', headers: adminHeaders })).status, 409);
  await db.exec(`UPDATE dhan_token SET refresh_started_at = NOW() - INTERVAL '61 seconds'`);
  assert.equal((await getToken()).status, 200);
});

test('admin endpoints reject everyone else', async () => {
  for (const [method, path] of [['GET', '/status'], ['POST', '/refresh'], ['GET', '/keys'], ['POST', '/keys'], ['DELETE', '/keys/1']]) {
    const res = await call(path, { method, headers: { 'x-api-key': apiKey } });
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test('keys are shown once, stored hashed, and validated', async () => {
  const created = await issueKey('  Asha - scanner  ');
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'Asha - scanner');
  assert.equal(created.body.created_by, 'core');
  assert.match(created.body.key, /^pn_dhan_[0-9a-f]{64}$/);

  await getToken(created.body.key);
  const list = (await call('/keys', { headers: adminHeaders })).body;
  const { rows } = await db.query('SELECT * FROM dhan_api_keys');
  assert.ok(!JSON.stringify([list, rows]).includes(created.body.key));
  assert.ok(!JSON.stringify(list).includes('key_hash'));
  assert.ok(list.find((k) => k.id === created.body.id).last_used_at);

  assert.equal((await issueKey(' ')).status, 400);
  assert.equal((await issueKey('x'.repeat(101))).status, 400);
  assert.equal((await issueKey({ a: 1 })).status, 400);
  assert.equal((await call('/keys', { method: 'POST', headers: { Authorization: adminHeaders.Authorization } })).status, 400);
  assert.equal((await call('/keys/abc', { method: 'DELETE', headers: adminHeaders })).status, 400);
});

test('expiry comes from the JWT, falling back to expiryTime as IST', () => {
  assert.equal(parseExpiry(jwt.sign({ exp: 1735701400 }, 'x'), 'ignored').getTime(), 1735701400000);
  assert.equal(parseExpiry('opaque', '2025-01-01T09:00:00.000').toISOString(), '2025-01-01T03:30:00.000Z');
  assert.equal(parseExpiry('opaque', '2025-01-01T09:00:00Z').toISOString(), '2025-01-01T09:00:00.000Z');
  assert.equal(parseExpiry('opaque', undefined), null);
  assert.equal(parseExpiry('opaque', 'garbage'), null);
});
