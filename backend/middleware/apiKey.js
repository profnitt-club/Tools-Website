const crypto = require('crypto');
const { sql } = require('../config/db');

const hashApiKey = (key) => crypto.createHash('sha256').update(key).digest('hex');

/**
 * API key authentication for team projects.
 * Expects the key in the `x-api-key` header and attaches its record to req.apiKey.
 */
async function apiKeyMiddleware(req, res, next) {
  const key = req.headers['x-api-key'];
  if (!key) {
    return res.status(401).json({ error: 'API key required in the x-api-key header.' });
  }

  try {
    const rows = await sql`
      UPDATE dhan_api_keys SET last_used_at = NOW()
      WHERE key_hash = ${hashApiKey(key)} AND revoked_at IS NULL
      RETURNING id, name
    `;
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or revoked API key.' });
    }
    req.apiKey = rows[0];
  } catch (err) {
    console.error('API key check error:', err.message);
    return res.status(500).json({ error: 'Server error.' });
  }
  next();
}

module.exports = { apiKeyMiddleware, hashApiKey };
