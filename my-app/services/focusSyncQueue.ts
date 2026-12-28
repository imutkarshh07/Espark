import { safeStorage } from './safeStorage';
import { studyService } from './studyService';

/**
 * Focus sessions are the only thing on the Focus screen that cannot be rebuilt:
 * the timer has already run. A finished 25 minute session used to be dropped
 * with a `.catch(() => {})` whenever the request failed (backend asleep, no
 * network, expired session), so the student lost the study hours, the streak
 * and the points with no message at all.
 *
 * Now a failed record is kept on the phone and sent the next time the app can
 * reach the server. Nothing is duplicated: an entry leaves the queue only after
 * the server accepted it.
 */
const QUEUE_KEY = '@espark_pending_focus_sessions';
const MAX_QUEUED = 50;

export interface FocusSessionPayload {
  durationSeconds?: number;
  durationMinutes?: number;
  subject?: string;
  timerOption?: string;
  completed?: boolean;
}

async function readQueue(): Promise<FocusSessionPayload[]> {
  try {
    const raw = await safeStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('[FocusSync] Could not read the pending queue:', err);
    return [];
  }
}

async function writeQueue(items: FocusSessionPayload[]): Promise<void> {
  try {
    await safeStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-MAX_QUEUED)));
  } catch (err) {
    console.warn('[FocusSync] Could not save the pending queue:', err);
  }
}

export const focusSyncQueue = {
  async queue(session: FocusSessionPayload): Promise<void> {
    const items = await readQueue();
    items.push(session);
    await writeQueue(items);
  },

  async pendingCount(): Promise<number> {
    return (await readQueue()).length;
  },

  /**
   * Send everything that is waiting. Returns how many entries are still
   * pending, so a screen can say "1 session will sync" instead of pretending
   * the session was saved.
   */
  async flush(): Promise<number> {
    const items = await readQueue();
    if (items.length === 0) return 0;

    const stillPending: FocusSessionPayload[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const session = items[index];
      try {
        await studyService.recordFocusSession(session);
      } catch (err) {
        // Keep this one and everything after it: the server is still not
        // reachable, so retrying the rest now would only fail again.
        stillPending.push(...items.slice(index));
        break;
      }
    }
    await writeQueue(stillPending);
    return stillPending.length;
  },

  /**
   * Record a finished session, falling back to the queue instead of losing it.
   */
  async record(session: FocusSessionPayload): Promise<'sent' | 'queued'> {
    try {
      await studyService.recordFocusSession(session);
      // A success means the server is reachable: clear anything older too.
      await this.flush();
      return 'sent';
    } catch (err) {
      console.warn('[FocusSync] Session could not be sent; keeping it on the phone:', err);
      await this.queue(session);
      return 'queued';
    }
  },
};
