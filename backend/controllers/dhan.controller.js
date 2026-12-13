const crypto = require('crypto');
const { sql } = require('../config/db');
const { hashApiKey } = require('../middleware/apiKey');
const dhanService = require('../services/dhan.service');

const KEY_PREFIX = 'pn_dhan_';

const getToken = async (req, res) => {
  try {
    res.json(await dhanService.getToken());
  } catch (err) {
    if (err instanceof dhanService.TokenUnavailableError) {
      return res.status(503).set('Retry-After', String(err.retryAfter)).json({ error: err.message });
    }
    console.error('Error getting Dhan token:', err.message);
    res.status(500).json({ error: 'Failed to get Dhan token.' });
  }
};

const scheduledRefresh = async (req, res) => {
  try {
    const refreshed = await dhanService.refreshToken('schedule');
    res.json({ refreshed });
  } catch (err) {
    // The service has already logged and stored the reason. A non-2xx marks the run as failed in Vercel.
    res.status(502).json({ error: 'Dhan token refresh failed.' });
  }
};

const getStatus = async (req, res) => {
  try {
    res.json(await dhanService.getStatus());
  } catch (err) {
    console.error('Error getting Dhan status:', err.message);
    res.status(500).json({ error: 'Failed to get Dhan token status.' });
  }
};

const adminRefresh = async (req, res) => {
  try {
    const refreshed = await dhanService.refreshToken('admin');
    if (!refreshed) {
      return res.status(409).json({ error: 'A refresh is already running. Try again in a minute.' });
    }
    res.json(await dhanService.getStatus());
  } catch (err) {
    if (err instanceof dhanService.TokenGenerationError) {
      return res.status(502).json({ error: err.message });
    }
    console.error('Error refreshing Dhan token:', err.message);
    res.status(500).json({ error: 'Failed to refresh Dhan token.' });
  }
};

const listKeys = async (req, res) => {
  try {
    const rows = await sql`
      SELECT id, name, key_prefix, created_by, created_at, last_used_at, revoked_at
      FROM dhan_api_keys
      ORDER BY revoked_at IS NOT NULL, created_at DESC
    `;
    res.json(rows);
  } catch (err) {
    console.error('Error listing Dhan API keys:', err.message);
    res.status(500).json({ error: 'Failed to list API keys.' });
  }
};

const createKey = async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 100) {
      return res.status(400).json({ error: 'A name of up to 100 characters is required.' });
    }

    const key = KEY_PREFIX + crypto.randomBytes(32).toString('hex');
    const rows = await sql`
      INSERT INTO dhan_api_keys (name, key_prefix, key_hash, created_by)
      VALUES (${name}, ${key.slice(0, KEY_PREFIX.length + 6)}, ${hashApiKey(key)}, ${req.admin.username})
      RETURNING id, name, key_prefix, created_by, created_at, last_used_at, revoked_at
    `;

    // Only the hash is stored, so this is the one time the full key is available.
    res.status(201).json({ ...rows[0], key });
  } catch (err) {
    console.error('Error creating Dhan API key:', err.message);
    res.status(500).json({ error: 'Failed to create API key.' });
  }
};

const revokeKey = async (req, res) => {
  try {
    const { id } = req.params;
    if (!/^\d{1,9}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid key ID.' });
    }

    const rows = await sql`
      UPDATE dhan_api_keys SET revoked_at = NOW()
      WHERE id = ${id} AND revoked_at IS NULL
      RETURNING id
    `;
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Active API key not found.' });
    }
    res.json({ message: 'API key revoked.' });
  } catch (err) {
    console.error('Error revoking Dhan API key:', err.message);
    res.status(500).json({ error: 'Failed to revoke API key.' });
  }
};

module.exports = {
  getToken,
  scheduledRefresh,
  getStatus,
  adminRefresh,
  listKeys,
  createKey,
  revokeKey,
};
