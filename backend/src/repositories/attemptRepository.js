const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'AttemptRepository';

class AttemptRepository {
  async getByUser(userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      return inMemoryStore.attempts.filter((a) => a.user_id === userId);
    }

    const { data, error } = await supabaseAdminClient
      .from('attempts')
      .select('*, tests(title, subject, chapter, total_questions)')
      .eq('user_id', userId)
      .order('started_at', { ascending: false });

    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }

  async getById(id, userId = null) {
    if (shouldUseMemoryStore(SCOPE)) {
      const att = inMemoryStore.attempts.find((a) => a.id === id);
      if (!att) return null;
      if (userId && att.user_id !== userId) return null;
      return att;
    }

    let query = supabaseAdminClient
      .from('attempts')
      .select('*, tests(title, subject, chapter, total_questions), answers(*, questions(*))')
      .eq('id', id);

    if (userId) query = query.eq('user_id', userId);

    const { data, error } = await query.maybeSingle();
    if (error) throw databaseError(SCOPE, error);
    return data || null;
  }

  async create(userId, testId) {
    if (shouldUseMemoryStore(SCOPE)) {
      const test = inMemoryStore.tests.find((t) => t.id === testId) || inMemoryStore.tests[0];
      const newAttempt = {
        id: `att-${Date.now()}`,
        user_id: userId,
        test_id: testId,
        score: 0.0,
        started_at: new Date().toISOString(),
        tests: test,
        answers: [],
      };
      inMemoryStore.attempts.unshift(newAttempt);
      return newAttempt;
    }

    const { data, error } = await supabaseAdminClient
      .from('attempts')
      .insert([{ user_id: userId, test_id: testId, score: 0.0, started_at: new Date().toISOString() }])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not start the attempt.');
    return data;
  }

  async recordAnswer(attemptId, questionId, selectedAnswer, isCorrect, timeTaken = 0) {
    if (shouldUseMemoryStore(SCOPE)) {
      const answer = {
        id: `ans-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        attempt_id: attemptId,
        question_id: questionId,
        selected_answer: selectedAnswer,
        is_correct: isCorrect,
        time_taken: timeTaken,
      };
      const att = inMemoryStore.attempts.find((a) => a.id === attemptId);
      if (att) {
        att.answers = att.answers || [];
        const existingIdx = att.answers.findIndex((a) => a.question_id === questionId);
        if (existingIdx >= 0) {
          att.answers[existingIdx] = answer;
        } else {
          att.answers.push(answer);
        }
      }
      return answer;
    }

    const { data, error } = await supabaseAdminClient
      .from('answers')
      .insert([
        {
          attempt_id: attemptId,
          question_id: questionId,
          selected_answer: selectedAnswer,
          is_correct: isCorrect,
          time_taken: timeTaken,
        },
      ])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not record the answer.');
    return data;
  }

  async completeAttempt(attemptId, score, completedAt = new Date().toISOString()) {
    if (shouldUseMemoryStore(SCOPE)) {
      const att = inMemoryStore.attempts.find((a) => a.id === attemptId);
      if (att) {
        att.score = score;
        att.completed_at = completedAt;
        return att;
      }
      return { id: attemptId, score, completed_at: completedAt };
    }

    const { data, error } = await supabaseAdminClient
      .from('attempts')
      .update({ score, completed_at: completedAt })
      .eq('id', attemptId)
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not complete the attempt.');
    return data;
  }
}

module.exports = new AttemptRepository();
