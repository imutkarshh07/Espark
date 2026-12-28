const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'ActivityRepository';

class ActivityRepository {
  async create(activity) {
    if (shouldUseMemoryStore(SCOPE)) {
      inMemoryStore.studyActivities.unshift(activity);
      return activity;
    }

    const { data, error } = await supabaseAdminClient
      .from('study_activities')
      .insert([
        {
          id: activity.id,
          user_id: activity.user_id,
          type: activity.type,
          title: activity.title,
          subject: activity.subject,
          points: activity.points,
          duration_seconds: activity.duration_seconds,
          created_at: activity.created_at,
        },
      ])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not record the study activity.');
    return data;
  }

  async getByUser(userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      return (inMemoryStore.studyActivities || []).filter((a) => a.user_id === userId);
    }

    const { data, error } = await supabaseAdminClient
      .from('study_activities')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }
}

module.exports = new ActivityRepository();
