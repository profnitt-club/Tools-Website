const crypto = require('crypto');

/**
 * AES-256-GCM encryption for secrets stored in the database.
 * DHAN_TOKEN_ENC_KEY must be 64 hex characters (openssl rand -hex 32).
 */
function getKey() {
  const hex = process.env.DHAN_TOKEN_ENC_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error('DHAN_TOKEN_ENC_KEY must be 64 hex characters.');
  }
  return Buffer.from(hex, 'hex');
}

function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64')).join('.');
}

function decrypt(box) {
  const [iv, tag, data] = box.split('.').map((part) => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt, getKey };
