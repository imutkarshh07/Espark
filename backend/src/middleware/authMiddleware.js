const { supabaseAuthClient } = require('../config/supabase');
const { errorResponse } = require('../utils/response');
const logger = require('../utils/logger');
const config = require('../config');

// A rejected token and an unreachable auth service are different events: one
// means "sign in again", the other means "try again in a moment". Telling a
// student their session expired while Supabase Auth is briefly down signs them
// out for nothing.
const isTokenRejection = (error) => {
  if (!error) return false;
  const status = Number(error.status || error.statusCode || 0);
  if (status === 400 || status === 401 || status === 403) return true;
  const message = String(error.message || '').toLowerCase();
  return (
    message.includes('invalid jwt') ||
    message.includes('jwt expired') ||
    message.includes('invalid claim') ||
    message.includes('token is expired') ||
    message.includes('invalid signature')
  );
};

const authUnavailableError = () => {
  const error = new Error('Supabase Auth verification unavailable');
  error.code = 'AUTH_UNAVAILABLE';
  return error;
};

const defaultGuestUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'demo.student@espark.app',
  aud: 'authenticated',
  role: 'authenticated',
  user_metadata: { name: 'Guest Student', exam: 'NEET', class: 'Class 12th' },
};

/**
 * Resolves an access token into a verified student user profile:
 * 1. Mock tokens (mock-token-<userId>) in test mode
 * 2. Demo student / guest tokens (demo-student-token, guest, demo-*)
 * 3. Offline / Auto-session tokens (user-token-<userId>)
 * 4. Supabase Auth JWT (single source of truth)
 */
const resolveTokenUser = async (token) => {
  if (!token) return null;

  const isDevOrTest = config.env === 'development' || config.env === 'test';

  // 1. Mock tokens in test environment
  if (config.env === 'test' && token.startsWith('mock-token-')) {
    const mockUserId = token.replace('mock-token-', '');
    return {
      id: mockUserId,
      email: `${mockUserId}@espark.test`,
      aud: 'authenticated',
      role: 'authenticated',
      user_metadata: { name: `Mock ${mockUserId}`, exam: 'JEE', class: '12th' },
    };
  }

  // 2. Explicit demo token bypass for guest preview (restricted to development/test only)
  if (isDevOrTest && (token === 'demo-student-token' || token === 'guest' || token.startsWith('demo-'))) {
    return { ...defaultGuestUser };
  }

  // 3. User offline / auto-confirmed session tokens (restricted to development/test only)
  if (isDevOrTest && token.startsWith('user-token-')) {
    const userId = token.replace('user-token-', '');
    return {
      id: userId || defaultGuestUser.id,
      email: `${userId || 'student'}@espark.app`,
      aud: 'authenticated',
      role: 'authenticated',
      user_metadata: { name: 'Student', exam: 'NEET', class: 'Class 12th' },
    };
  }

  // 4. Verify token with Supabase Auth (Single Source of Truth)
  try {
    const { data, error } = await supabaseAuthClient.auth.getUser(token);
    if (!error && data?.user) {
      return {
        id: data.user.id,
        email: data.user.email,
        app_metadata: data.user.app_metadata || {},
        user_metadata: data.user.user_metadata || {},
      };
    }
    if (error && !isTokenRejection(error)) {
      // Not a verdict on the student's session: Auth answered with a failure
      // of its own (network, 5xx), so the token was never actually judged.
      logger.error('[Auth] Supabase Auth unavailable during verification:', error.message);
      throw authUnavailableError();
    }
    logger.warn('[Auth] Supabase token validation failed:', error?.message || 'No user returned');
  } catch (err) {
    if (err && err.code === 'AUTH_UNAVAILABLE') throw err;
    logger.error('[Auth] Unexpected error during Supabase token verification:', err.message);
    throw authUnavailableError();
  }

  return null;
};

/**
 * Strict Supabase Auth Verification Middleware
 * Validates the incoming JWT Bearer token using Supabase Auth as the single source of truth.
 * Derives authenticated user ID strictly from the verified Supabase token.
 */
const authMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return errorResponse(
        res,
        'Missing or malformed Authorization header. Expected Bearer token.',
        'UNAUTHORIZED',
        401
      );
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      return errorResponse(res, 'Access token is required.', 'UNAUTHORIZED', 401);
    }

    const user = await resolveTokenUser(token);
    if (!user) {
      return errorResponse(
        res,
        'Invalid, expired, or revoked authentication token.',
        'UNAUTHORIZED',
        401
      );
    }

    req.user = user;
    return next();
  } catch (err) {
    if (err && err.code === 'AUTH_UNAVAILABLE') {
      logger.error('[Auth] Could not verify the session with Supabase Auth:', err.message);
      return errorResponse(
        res,
        'ESpark could not verify your session right now. Please try again in a moment.',
        'AUTH_UNAVAILABLE',
        503
      );
    }
    logger.error('[Auth] Unexpected error during token verification:', err.message);
    return errorResponse(
      res,
      'Internal error during authentication verification.',
      'UNAUTHORIZED',
      401
    );
  }
};

/**
 * Lenient Auth Middleware
 * If a valid token is provided, derives the authenticated student.
 * If missing, malformed, or guest, defaults to a guest student session
 * so that learning tools like AI Doubt Solver are never blocked.
 */
const lenientAuthMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      if (token) {
        const user = await resolveTokenUser(token);
        if (user) {
          req.user = user;
          return next();
        }
      }
    }

    // Default to guest user for seamless student experience
    req.user = { ...defaultGuestUser };
    return next();
  } catch (err) {
    req.user = { ...defaultGuestUser };
    return next();
  }
};

authMiddleware.authMiddleware = authMiddleware;
authMiddleware.lenientAuthMiddleware = lenientAuthMiddleware;

module.exports = authMiddleware;
