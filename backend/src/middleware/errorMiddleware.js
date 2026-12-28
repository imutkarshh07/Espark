const logger = require('../utils/logger');
const { errorResponse } = require('../utils/response');

/**
 * Centralized Error Handling Middleware
 */
const errorMiddleware = (err, req, res, next) => {
  logger.error(`[ErrorMiddleware] ${req.method} ${req.originalUrl}:`, err);

  // Handle Joi validation errors
  if (err.isJoi) {
    return errorResponse(
      res,
      err.details ? err.details.map((d) => d.message).join(', ') : 'Validation error',
      'VALIDATION_ERROR',
      400,
      err.details
    );
  }

  // Handle multer upload errors (file too large, wrong field name)
  if (err && err.name === 'MulterError') {
    const statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return errorResponse(res, `Upload rejected: ${err.message}`, 'UPLOAD_REJECTED', statusCode);
  }

  // Handle custom AppError
  const statusCode = err.statusCode || 500;
  const code = err.code || 'INTERNAL_SERVER_ERROR';
  const message = err.message || 'An unexpected error occurred on the server.';

  // Do not leak stack traces or raw database error dumps to clients
  const safeMessage = statusCode === 500 && process.env.NODE_ENV === 'production'
    ? 'An unexpected error occurred. Please try again later.'
    : message;

  // A busy AI says how long to wait, in a header and in the body, so the client
  // can tell the student instead of leaving them to guess.
  const retryAfterSeconds = err.retryAfterSeconds;
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    res.set('Retry-After', String(Math.round(retryAfterSeconds)));
  }

  return errorResponse(res, safeMessage, code, statusCode, null, retryAfterSeconds);
};

// 404 Route Not Found Middleware
const notFoundMiddleware = (req, res) => {
  return errorResponse(
    res,
    `Route ${req.method} ${req.originalUrl} not found.`,
    'ROUTE_NOT_FOUND',
    404
  );
};

module.exports = {
  errorMiddleware,
  notFoundMiddleware,
};
