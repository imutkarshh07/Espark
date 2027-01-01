import { authService } from './authService';
import { studyService } from './studyService';

/**
 * The signed-in student, as every screen should see them.
 *
 * The profile row in the backend is the source of truth; the Supabase account
 * metadata is only a fallback for a profile that has not been created yet. The
 * More tab used to read the metadata directly, which is why it could say "NEET
 * Aspirant" while the profile screen said "JEE Aspirant".
 */
export interface Identity {
  name: string;
  exam: string;
  class: string;
  avatarUrl: string | null;
  email: string;
  isDemo: boolean;
}

const FRESH_FOR_MS = 60_000;

let current: Identity | null = null;
let loadedAt = 0;
let inFlight: Promise<Identity | null> | null = null;
const listeners = new Set<(identity: Identity | null) => void>();

const notify = () => {
  listeners.forEach((listener) => listener(current));
};

export const getIdentity = (): Identity | null => current;

export function subscribeIdentity(listener: (identity: Identity | null) => void): () => void {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}

export function setIdentity(patch: Partial<Identity>): void {
  const base: Identity = current || {
    name: '',
    exam: 'NEET',
    class: 'Class 12th',
    avatarUrl: null,
    email: '',
    isDemo: false,
  };
  current = { ...base, ...patch };
  loadedAt = Date.now();
  notify();
}

/** Reloads the profile. Cached for a minute unless a caller forces it. */
export async function refreshIdentity(force = false): Promise<Identity | null> {
  if (!force && current && Date.now() - loadedAt < FRESH_FOR_MS) return current;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const [profile, user] = await Promise.all([
      studyService.getProfile().catch(() => null),
      authService.getCurrentUser().catch(() => null),
    ]);
    if (!profile && !user) return current;

    const email = profile?.email || user?.email || '';
    current = {
      name: profile?.name || user?.name || 'Student',
      exam: profile?.exam || user?.exam || 'NEET',
      class: profile?.class || user?.class || 'Class 12th',
      avatarUrl: profile?.avatar_url || null,
      email,
      isDemo: Boolean((user as any)?.isDemo || email.includes('demo')),
    };
    loadedAt = Date.now();
    notify();
    return current;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}
