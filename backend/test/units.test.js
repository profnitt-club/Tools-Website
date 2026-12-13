const test = require('node:test');
const assert = require('node:assert/strict');
const { generateTotp } = require('../utils/totp');
const { encrypt, decrypt } = require('../utils/secretBox');

// RFC 6238 appendix B (SHA-1), truncated from 8 digits to 6.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('TOTP matches the RFC 6238 vectors', () => {
  const vectors = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];
  for (const [seconds, code] of vectors) {
    assert.equal(generateTotp(RFC_SECRET, seconds * 1000), code);
  }
});

test('TOTP accepts secrets with spaces and lowercase, and rejects bad ones', () => {
  assert.equal(generateTotp('gezd gnbv gy3t qojq gezd gnbv gy3t qojq', 59000), '287082');
  assert.throws(() => generateTotp('not-base32!'), /base32/);
  assert.throws(() => generateTotp(' '), /empty/);
});

test('encryption round-trips and rejects tampering and wrong keys', () => {
  process.env.DHAN_TOKEN_ENC_KEY = 'a'.repeat(64);
  const box = encrypt('secret-token');
  assert.ok(!box.includes('secret-token'));
  assert.equal(decrypt(box), 'secret-token');
  assert.notEqual(encrypt('secret-token'), box);

  const [iv, tag, data] = box.split('.');
  const flipped = Buffer.from(data, 'base64');
  flipped[0] ^= 1;
  assert.throws(() => decrypt([iv, tag, flipped.toString('base64')].join('.')));

  process.env.DHAN_TOKEN_ENC_KEY = 'b'.repeat(64);
  assert.throws(() => decrypt(box));
  process.env.DHAN_TOKEN_ENC_KEY = 'short';
  assert.throws(() => encrypt('x'), /64 hex/);
});
