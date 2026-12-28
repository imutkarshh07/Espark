/**
 * Standardized API Response Helpers
 */

const successResponse = (res, data, statusCode = 200, message = null) => {
  const payload = {
    success: true,
    data: data !== undefined ? data : null,
  };
  if (message) {
    payload.message = message;
  }
  return res.status(statusCode).json(payload);
};

const errorResponse = (res, message, code = 'INTERNAL_ERROR', statusCode = 500, details = null, retryAfterSeconds = null) => {
  const payload = {
    success: false,
    error: {
      code,
      message,
    },
  };
  if (details) {
    payload.error.details = details;
  }
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    payload.error.retry_after_seconds = Math.round(retryAfterSeconds);
  }
  return res.status(statusCode).json(payload);
};

module.exports = {
  successResponse,
  errorResponse,
};
