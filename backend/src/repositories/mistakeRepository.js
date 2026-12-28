const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'MistakeRepository';
const SELECT = '*, questions(*), insights(*, practice_questions(*)), attempts(test_id, tests(title, subject))';

class MistakeRepository {
  async getByUser(userId, category = null) {
    if (shouldUseMemoryStore(SCOPE)) {
      let results = inMemoryStore.mistakes.filter((m) => m.user_id === userId);
      if (category) results = results.filter((m) => m.category === category);
      return results;
    }

    let query = supabaseAdminClient
      .from('mistakes')
      .select(SELECT)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (category) query = query.eq('category', category);

    const { data, error } = await query;
    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }

  async getById(id, userId = null) {
    if (shouldUseMemoryStore(SCOPE)) {
      const mistake = inMemoryStore.mistakes.find((m) => m.id === id);
      if (!mistake) return null;
      if (userId && mistake.user_id !== userId) return null;
      return mistake;
    }

    let query = supabaseAdminClient.from('mistakes').select(SELECT).eq('id', id);
    if (userId) query = query.eq('user_id', userId);

    const { data, error } = await query.maybeSingle();
    if (error) throw databaseError(SCOPE, error);
    return data || null;
  }

  async create(mistakeData) {
    if (shouldUseMemoryStore(SCOPE)) {
      const newMistake = {
        id: `mst-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        ...mistakeData,
        created_at: new Date().toISOString(),
      };
      inMemoryStore.mistakes.unshift(newMistake);
      return newMistake;
    }

    const { data, error } = await supabaseAdminClient
      .from('mistakes')
      .insert([mistakeData])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not save the mistake record.');
    return data;
  }

  async updateDiagnosis(id, updates) {
    if (shouldUseMemoryStore(SCOPE)) {
      const mistake = inMemoryStore.mistakes.find((m) => m.id === id);
      if (mistake) {
        Object.assign(mistake, updates);
        return mistake;
      }
      return { id, ...updates };
    }

    const { data, error } = await supabaseAdminClient
      .from('mistakes')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not update the mistake diagnosis.');
    return data;
  }
}

module.exports = new MistakeRepository();
