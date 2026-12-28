const { isSupabaseConfigured } = require('../config/supabase');
const logger = require('../utils/logger');

const warnedScopes = new Set();

/**
 * Repositories only fall back to the process-local store when Supabase is not
 * configured at all (local development). Once Supabase is configured, a failed
 * query is an error, not a silent switch to memory.
 */
function shouldUseMemoryStore(scope) {
  if (isSupabaseConfigured()) return false;
  if (!warnedScopes.has(scope)) {
    warnedScopes.add(scope);
    logger.warn(
      `[${scope}] Supabase is not configured; using the process-local store. ` +
        'Records are lost when the process restarts.'
    );
  }
  return true;
}

function databaseError(scope, error, message = 'The database is unavailable. Please try again.') {
  logger.error(`[${scope}] Database error: ${error && error.message ? error.message : error}`);
  const err = new Error(message);
  err.statusCode = 503;
  err.code = 'DATABASE_UNAVAILABLE';
  return err;
}

module.exports = { shouldUseMemoryStore, databaseError };
