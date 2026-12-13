const crypto = require('crypto');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

/**
 * Only allow Vercel's scheduler, which sends `Authorization: Bearer <CRON_SECRET>`.
 * Rejects every request if CRON_SECRET is not configured.
 */
function cronAuthMiddleware(req, res, next) {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.authorization || '';

  if (!secret || !crypto.timingSafeEqual(sha256(header), sha256(`Bearer ${secret}`))) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }
  next();
}

module.exports = cronAuthMiddleware;
