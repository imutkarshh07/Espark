const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'InsightRepository';
const SELECT = '*, practice_questions(*), mistakes(*, questions(*))';

class InsightRepository {
  async getByUser(userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      return inMemoryStore.insights.filter((i) => i.user_id === userId);
    }

    const { data, error } = await supabaseAdminClient
      .from('insights')
      .select(SELECT)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }

  async getById(id, userId = null) {
    if (shouldUseMemoryStore(SCOPE)) {
      const insight = inMemoryStore.insights.find((i) => i.id === id);
      if (!insight) return null;
      if (userId && insight.user_id !== userId) return null;
      return insight;
    }

    let query = supabaseAdminClient.from('insights').select(SELECT).eq('id', id);
    if (userId) query = query.eq('user_id', userId);

    const { data, error } = await query.maybeSingle();
    if (error) throw databaseError(SCOPE, error);
    return data || null;
  }

  async create(insightData, practiceQuestions = []) {
    const questions = (practiceQuestions || []).map((pq) => ({
      question_text: pq.question_text || pq.question,
      options: pq.options || [],
      correct_answer: pq.correct_answer || pq.answer,
      explanation: pq.explanation || null,
    }));

    if (shouldUseMemoryStore(SCOPE)) {
      const newInsight = {
        id: `ins-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        ...insightData,
        created_at: new Date().toISOString(),
        practice_questions: questions.map((pq, idx) => ({ id: `pq-${Date.now()}-${idx}`, ...pq })),
      };
      inMemoryStore.insights.unshift(newInsight);
      return newInsight;
    }

    const { data: insight, error } = await supabaseAdminClient
      .from('insights')
      .insert([insightData])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not save the insight.');

    if (questions.length > 0) {
      const { data: insertedPq, error: pqError } = await supabaseAdminClient
        .from('practice_questions')
        .insert(questions.map((pq) => ({ insight_id: insight.id, ...pq })))
        .select();
      if (pqError) throw databaseError(SCOPE, pqError, 'Could not save the practice questions.');
      insight.practice_questions = insertedPq || [];
    } else {
      insight.practice_questions = [];
    }
    return insight;
  }

  /**
   * Replace the insight (and its practice questions) for one mistake, used when
   * a failed diagnosis is retried.
   */
  async replaceForMistake(mistakeId, insightData, practiceQuestions = []) {
    if (shouldUseMemoryStore(SCOPE)) {
      inMemoryStore.insights = inMemoryStore.insights.filter((i) => i.mistake_id !== mistakeId);
      return this.create(insightData, practiceQuestions);
    }

    const { error: deleteError } = await supabaseAdminClient
      .from('insights')
      .delete()
      .eq('mistake_id', mistakeId);
    if (deleteError) throw databaseError(SCOPE, deleteError, 'Could not replace the previous insight.');

    return this.create(insightData, practiceQuestions);
  }
}

module.exports = new InsightRepository();
