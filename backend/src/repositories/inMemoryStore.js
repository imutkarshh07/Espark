const logger = require('../utils/logger');

/**
 * Process-local store used only when Supabase is not configured (local
 * development, or a deliberately credential-free demo run).
 *
 * It deliberately does NOT write runtime data into the repository: the old
 * implementation persisted attempts/focus sessions into a committed
 * `src/data/activity_store.json`, which mixed live data into source control and
 * made a misconfigured deployment look healthy. Records now live in Postgres
 * whenever Supabase is configured, and are lost on restart when it is not.
 */
const inMemoryStore = {
  profiles: new Map([
    [
      '00000000-0000-0000-0000-000000000001',
      {
        id: '00000000-0000-0000-0000-000000000001',
        name: 'Guest Student',
        class: 'Class 12th',
        exam: 'NEET',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
  ]),

  tests: [],
  attempts: [],
  focusSessions: [],
  studyActivities: [],
  mistakes: [],
  insights: [],
  documents: [],

  describe() {
    return {
      backend: 'process-memory',
      documents: this.documents.length,
      tests: this.tests.length,
      attempts: this.attempts.length,
      mistakes: this.mistakes.length,
      insights: this.insights.length,
      focusSessions: this.focusSessions.length,
    };
  },
};

logger.debug('[InMemoryStore] Process-local store initialised (empty).');

module.exports = inMemoryStore;
