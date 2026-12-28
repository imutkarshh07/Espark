const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'FocusSessionRepository';

class FocusSessionRepository {
  async create(session) {
    if (shouldUseMemoryStore(SCOPE)) {
      inMemoryStore.focusSessions.push(session);
      return session;
    }

    const { data, error } = await supabaseAdminClient
      .from('focus_sessions')
      .insert([
        {
          id: session.id,
          user_id: session.user_id,
          duration_seconds: session.duration_seconds,
          duration_minutes: session.duration_minutes,
          subject: session.subject,
          completed: session.completed,
          timer_option: session.timer_option,
          created_at: session.created_at,
        },
      ])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not save the focus session.');
    return data;
  }

  async getByUser(userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      return (inMemoryStore.focusSessions || []).filter((s) => s.user_id === userId);
    }

    const { data, error } = await supabaseAdminClient
      .from('focus_sessions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }
}

module.exports = new FocusSessionRepository();
