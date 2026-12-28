const rateLimit = require('express-rate-limit');

// Health checks must never spend a student's request budget. Render probes the
// service, and the mobile app pings it to wake a spun-down free instance.
const skipHealthChecks = (req) => {
  const path = (req.path || '').toLowerCase();
  return path === '/' || path === '/api' || path === '/health' || path === '/api/health';
};

// A 429 has to tell the client two things it can act on: a plain sentence and
// how long to wait. The provider's own wording never belongs here.
const handlerFor = (sentence) => (req, res) => {
  const resetTime = req.rateLimit && req.rateLimit.resetTime;
  const waitMs = resetTime ? Math.max(0, new Date(resetTime).getTime() - Date.now()) : 60000;
  const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));

  res.set('Retry-After', String(retryAfterSeconds));
  return res.status(429).json({
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: `${sentence} Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      retry_after_seconds: retryAfterSeconds,
    },
  });
};

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300, // Limit each IP to 300 requests per window
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipHealthChecks,
  handler: handlerFor('ESpark is handling a lot of requests right now.'),
});

const strictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200, // Increased capacity for continuous practice and doubt solving
  skip: (req) => process.env.NODE_ENV === 'test' || skipHealthChecks(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerFor('ESpark is handling a lot of AI requests right now.'),
});

module.exports = {
  generalLimiter,
  strictLimiter,
  skipHealthChecks,
  handlerFor,
};
