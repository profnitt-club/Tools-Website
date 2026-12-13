const express = require('express');
const authMiddleware = require('../middleware/auth');
const cronAuthMiddleware = require('../middleware/cronAuth');
const { apiKeyMiddleware } = require('../middleware/apiKey');
const dhanController = require('../controllers/dhan.controller');

const router = express.Router();

// Responses here can contain credentials, so nothing may cache them.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/**
 * GET /api/dhan/token
 * Team projects (x-api-key) — get the current Dhan access token.
 */
router.get('/token', apiKeyMiddleware, dhanController.getToken);

/**
 * GET /api/dhan/cron/refresh
 * Vercel schedule (CRON_SECRET) — generate the daily token.
 */
router.get('/cron/refresh', cronAuthMiddleware, dhanController.scheduledRefresh);

/**
 * GET /api/dhan/status
 * Admin — token expiry and last error. Never returns the token.
 */
router.get('/status', authMiddleware, dhanController.getStatus);

/**
 * POST /api/dhan/refresh
 * Admin — generate a new token now.
 */
router.post('/refresh', authMiddleware, dhanController.adminRefresh);

/**
 * GET /api/dhan/keys
 * Admin — list API keys (without the keys themselves).
 */
router.get('/keys', authMiddleware, dhanController.listKeys);

/**
 * POST /api/dhan/keys
 * Admin — issue an API key. The full key is returned only once.
 */
router.post('/keys', authMiddleware, dhanController.createKey);

/**
 * DELETE /api/dhan/keys/:id
 * Admin — revoke an API key.
 */
router.delete('/keys/:id', authMiddleware, dhanController.revokeKey);

module.exports = router;
