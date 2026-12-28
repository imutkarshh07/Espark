import axios from 'axios';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { safeStorage } from './safeStorage';
import { notifySessionExpired } from './sessionExpiry';

// Default development LAN IP of host machine for real physical phone preview builds
const DEV_LAN_IP = '10.140.123.214';

const getBackendBaseUrl = (): string => {
  // 1. Try extracting host IP from Metro / Expo Go environment
  let detectedIp: string | null = null;
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoGo?.debuggerHost ||
    (Constants as any).manifest?.debuggerHost;

  if (hostUri) {
    const rawIp = hostUri.split(':')[0];
    if (rawIp && rawIp !== 'localhost' && rawIp !== '127.0.0.1') {
      detectedIp = rawIp;
    }
  }

  if (!detectedIp) {
    const expUrl = (Constants as any).experienceUrl;
    if (typeof expUrl === 'string' && expUrl.includes('://')) {
      const hostPart = expUrl.split('://')[1];
      if (hostPart) {
        const rawIp = hostPart.split('/')[0].split(':')[0];
        if (rawIp && rawIp !== 'localhost' && rawIp !== '127.0.0.1') {
          detectedIp = rawIp;
        }
      }
    }
  }

  // If connected via Metro (Expo Go on physical phone), use the live Metro IP
  if (detectedIp) {
    return `http://${detectedIp}:5000/api`;
  }

  // 2. If explicit EXPO_PUBLIC_API_URL is provided, use it
  const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (envUrl) {
    if (Platform.OS === 'android' && envUrl.includes('localhost')) {
      return Constants.isDevice ? envUrl.replace('localhost', DEV_LAN_IP) : envUrl.replace('localhost', '10.0.2.2');
    }
    return envUrl;
  }

  // 3. Android: Physical device vs Emulator
  if (Platform.OS === 'android') {
    // On physical phone (e.g. installed preview APK), 10.0.2.2 is unreachable, so use LAN IP
    if (Constants.isDevice) {
      return `http://${DEV_LAN_IP}:5000/api`;
    }
    return 'http://10.0.2.2:5000/api';
  }

  // 4. iOS Simulator & Web fallback
  return 'http://localhost:5000/api';
};

export const API_BASE_URL = getBackendBaseUrl();

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000, // 60s timeout for deep multimodal AI reasoning on images/PDFs
  headers: {
    'Content-Type': 'application/json',
  },
});

const PRIMARY_DEMO_TOKEN_KEY = '@study_insights_demo_token';
const LEGACY_DEMO_TOKEN_KEY = 'espark_demo_token';

// A rejected session is not a failure the student can read about in server
// words: it needs a refresh, and failing that one plain sentence and the way
// back to sign-in.
export const SESSION_EXPIRED_CODE = 'SESSION_EXPIRED';
export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again to continue.';

export interface ApiError {
  code: string;
  message: string;
  status?: number;
  retryAfterSeconds?: number;
  needsSignIn?: boolean;
  /** The app already showed the student what happened; do not alert again. */
  handled?: boolean;
  isNetworkError: boolean;
}

/** True when the only way forward is the sign-in screen. */
export const isSessionExpired = (err: any): boolean =>
  err?.code === SESSION_EXPIRED_CODE || err?.needsSignIn === true;

// Server messages are written for logs, so they are never shown as-is. Each
// code the API can return gets one short sentence a student can act on.
const CODE_MESSAGES: Record<string, string> = {
  AUTH_UNAVAILABLE: 'ESpark could not check your session right now. Please try again in a moment.',
  DATABASE_UNAVAILABLE: 'ESpark is having trouble reaching its data. Please try again in a moment.',
  AI_PROVIDER_NOT_CONFIGURED: 'The AI service is not available right now. Please try again later.',
  AI_PROVIDER_INVALID_RESPONSE: 'The AI service sent back something unreadable. Please try again.',
  AI_PROVIDER_TIMEOUT: 'The AI service took too long to answer. Please try again.',
  VALIDATION_ERROR: 'Please check the details and try again.',
  NOT_FOUND: 'That item is no longer available.',
  FORBIDDEN: 'You do not have access to that.',
};

const waitMinutesFor = (retryAfterSeconds?: number): number => {
  const seconds =
    Number.isFinite(retryAfterSeconds) && (retryAfterSeconds as number) > 0
      ? (retryAfterSeconds as number)
      : 60;
  return Math.max(1, Math.ceil(seconds / 60));
};

const busyMessage = (retryAfterSeconds?: number): string => {
  const minutes = waitMinutesFor(retryAfterSeconds);
  return `ESpark is busy right now. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
};

const describeError = (status: number, code: string, retryAfterSeconds?: number): string => {
  if (code === 'RATE_LIMIT_EXCEEDED' || code === 'AI_PROVIDER_RATE_LIMITED' || status === 429) {
    return busyMessage(retryAfterSeconds);
  }
  const known = CODE_MESSAGES[code];
  if (known) return known;
  if (status === 401 || status === 403) return SESSION_EXPIRED_MESSAGE;
  if (status === 404) return CODE_MESSAGES.NOT_FOUND;
  if (status === 413) return 'The attachment is too large. Please choose a file smaller than 10 MB.';
  if (status === 400 || status === 422) return CODE_MESSAGES.VALIDATION_ERROR;
  if (status === 502) return 'The AI service gateway is temporarily unavailable. Please try again.';
  if (status === 503) return 'The AI service is temporarily unavailable. Please try again.';
  if (status === 504) return 'The AI service took too long to respond. Please try again.';
  if (status >= 500) return 'The server could not complete this request. Please try again.';
  return 'The request could not be completed. Please try again.';
};

// One refresh at a time: a screen that fires three calls at once must not start
// three refreshes, and Supabase rotates the refresh token on every use.
let refreshInFlight: Promise<string | null> | null = null;

const refreshAccessToken = (): Promise<string | null> => {
  if (refreshInFlight) return refreshInFlight;
  const attempt = (async () => {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data?.session?.access_token) {
        return data.session.access_token;
      }
      console.warn('[Mobile API] Session refresh failed:', error?.message || 'no session');
    } catch (err) {
      console.warn('[Mobile API] Session refresh threw:', err);
    }
    return null;
  })();
  refreshInFlight = attempt.finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
};

// Transient server and provider states: a cold start, a busy AI or a proxy
// hiccup. One press used to turn any of these into a dead-end dialog, so a
// generation now waits and asks again instead of giving up on the first no.
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 1200;
const RETRY_MAX_DELAY_MS = 15000;

// Only requests that are safe to repeat are retried. Generating a test is
// included because the server returns the test it just built for a repeat
// press instead of paying for a second generation. Asking a doubt and asking
// for a diagnosis are included because they only ever run after a failure:
// a retry cannot double-charge a student for an answer that never arrived.
const RETRYABLE_POST_PATHS = ['/tests/generate', '/rag/ask-doubt', '/diagnose'];
const isRetryableRequest = (config?: { method?: string; url?: string }) => {
  const method = (config?.method || 'get').toLowerCase();
  if (method === 'get' || method === 'head' || method === 'options') return true;
  const url = config?.url || '';
  return method === 'post' && RETRYABLE_POST_PATHS.some((path) => url.includes(path));
};

// Attach real Supabase access token or explicit demo token
api.interceptors.request.use(async (config) => {
  try {
    // If an Authorization header is already provided on the request, preserve it
    if (config.headers?.Authorization) {
      return config;
    }

    // 1. Try real Supabase session
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      config.headers.Authorization = `Bearer ${session.access_token}`;
      return config;
    }

    // 2. Try stored student/demo tokens across safeStorage and AsyncStorage
    const demoToken =
      (await safeStorage.getItem(PRIMARY_DEMO_TOKEN_KEY)) ||
      (await safeStorage.getItem(LEGACY_DEMO_TOKEN_KEY)) ||
      (await AsyncStorage.getItem(PRIMARY_DEMO_TOKEN_KEY)) ||
      (await AsyncStorage.getItem(LEGACY_DEMO_TOKEN_KEY));

    if (demoToken) {
      config.headers.Authorization = `Bearer ${demoToken}`;
      return config;
    }

    // 3. No session and no demo login. The old code sent a made-up
    //    'demo-student-token' here, which production rejects with a 401 the
    //    student could not act on. Send no token instead: the 401 path below
    //    then refreshes or asks for a sign-in, and dev keeps its guest shortcut.
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      config.headers.Authorization = 'Bearer demo-student-token';
    }
  } catch (err) {
    console.warn('[Mobile API] Auth session token lookup failed:', err);
  }
  return config;
});

api.interceptors.response.use(
  (response) => response.data,
  async (error) => {
    const requestConfig: any = error.config || {};
    const status: number | undefined = error.response?.status;

    // 0. A rejected session. Refresh once and replay the same request; only
    //    when the refresh itself fails does the student hear about it, and
    //    then with one plain line and the way back to sign-in.
    if (status === 401) {
      if (!requestConfig.__authRetried) {
        requestConfig.__authRetried = true;
        const token = await refreshAccessToken();
        if (token) {
          requestConfig.headers = {
            ...(requestConfig.headers || {}),
            Authorization: `Bearer ${token}`,
          };
          return api(requestConfig);
        }
      }
      notifySessionExpired();
      return Promise.reject({
        code: SESSION_EXPIRED_CODE,
        message: SESSION_EXPIRED_MESSAGE,
        status: 401,
        needsSignIn: true,
        handled: true,
        isNetworkError: false,
      } as ApiError);
    }

    // 1. Retry a transient failure before turning it into a message
    if (
      status &&
      RETRYABLE_STATUSES.has(status) &&
      isRetryableRequest(requestConfig) &&
      (requestConfig.__retryCount || 0) < MAX_RETRIES
    ) {
      requestConfig.__retryCount = (requestConfig.__retryCount || 0) + 1;
      const retryAfterSeconds = Number(error.response.headers?.['retry-after']);
      const delayMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? Math.min(retryAfterSeconds * 1000, RETRY_MAX_DELAY_MS)
        : Math.min(
            RETRY_BASE_DELAY_MS * 2 ** (requestConfig.__retryCount - 1) + Math.random() * 600,
            RETRY_MAX_DELAY_MS
          );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return api(requestConfig);
    }

    // 2. Server returned a structured HTTP response (4xx or 5xx). The code
    //    decides the sentence; the server's own words stay out of the UI.
    if (error.response) {
      const responseData = error.response.data;
      const code: string =
        responseData?.error?.code ||
        (status && status >= 500 ? 'SERVER_ERROR' : 'REQUEST_FAILED');
      const rawRetryAfter = Number(
        responseData?.error?.retry_after_seconds ?? error.response.headers?.['retry-after']
      );
      const retryAfterSeconds = Number.isFinite(rawRetryAfter) && rawRetryAfter > 0 ? rawRetryAfter : undefined;
      return Promise.reject({
        code,
        message: describeError(status as number, code, retryAfterSeconds),
        status,
        retryAfterSeconds,
        isNetworkError: false,
      } as ApiError);
    }

    // 3. Timeout error
    if (error.code === 'ECONNABORTED' || error.message?.toLowerCase().includes('timeout')) {
      return Promise.reject({
        code: 'AI_PROVIDER_TIMEOUT',
        message: 'ESpark is taking too long to respond. Please try again.',
        isNetworkError: true,
      } as ApiError);
    }

    // 4. Network unreachable / connection refused
    const isConnRefused = error.message?.includes('ECONNREFUSED') || error.code === 'ERR_NETWORK';
    return Promise.reject({
      code: isConnRefused ? 'BACKEND_UNREACHABLE' : 'NETWORK_ERROR',
      message: isConnRefused
        ? API_BASE_URL.startsWith('https://')
          ? 'Unable to reach ESpark servers. Check your internet connection and try again.'
          : `Unable to connect to ESpark backend at ${API_BASE_URL}. Ensure your phone and computer are connected to the same Wi-Fi and the backend is running.`
        : 'A network error interrupted the request. Check your connection and try again.',
      isNetworkError: true,
    } as ApiError);
  }
);

export default api;
