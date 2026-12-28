const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'TestRepository';

// Removes duplicate questions based on lowercase, trimmed question text
function removeDuplicateQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  const seen = new Set();

  return questions.filter((question) => {
    if (!question) return false;
    const raw = question.question || question.question_text || question.text || '';
    const key = String(raw).trim().toLowerCase();

    if (!key || seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

class TestRepository {
  async getByUser(userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      return inMemoryStore.tests.filter((t) => t.user_id === userId);
    }

    const { data, error } = await supabaseAdminClient
      .from('tests')
      .select('*, questions(count)')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }

  async getSeenQuestionTexts(userId) {
    const seen = new Set();

    if (shouldUseMemoryStore(SCOPE)) {
      for (const t of inMemoryStore.tests) {
        if (t.user_id === userId && Array.isArray(t.questions)) {
          for (const q of t.questions) {
            if (q && q.question_text) seen.add(q.question_text.trim());
          }
        }
      }
      return Array.from(seen);
    }

    {
      // Collect from the questions of this user's previous tests
      const { data: userTests, error: testErr } = await supabaseAdminClient
        .from('tests')
        .select('id')
        .eq('user_id', userId);

      if (!testErr && userTests && userTests.length > 0) {
        const testIds = userTests.map((t) => t.id);
        const { data: qs, error: qErr } = await supabaseAdminClient
          .from('questions')
          .select('question_text')
          .in('test_id', testIds);

        if (qErr) throw qErr;
        for (const q of qs || []) {
          if (q && q.question_text) seen.add(q.question_text.trim());
        }
      }
    }
    return Array.from(seen);
  }

  async getById(id, userId = null) {
    if (shouldUseMemoryStore(SCOPE)) {
      const found = inMemoryStore.tests.find((t) => t.id === id);
      if (!found) return null;
      if (userId && found.user_id && found.user_id !== userId) return null;
      if (Array.isArray(found.questions)) {
        found.questions = removeDuplicateQuestions(found.questions);
      }
      return found;
    }

    let query = supabaseAdminClient
      .from('tests')
      .select('*, questions(*)')
      .eq('id', id);

    if (userId) query = query.eq('user_id', userId);

    const { data, error } = await query.maybeSingle();
    if (error) throw databaseError(SCOPE, error);
    if (!data) return null;
    if (Array.isArray(data.questions)) {
      data.questions = removeDuplicateQuestions(data.questions);
    }
    return data;
  }

  async create(testData, questions = []) {
    const uniqueQuestions = removeDuplicateQuestions(questions);

    if (!shouldUseMemoryStore(SCOPE)) {
      const { data: test, error: testError } = await supabaseAdminClient
        .from('tests')
        .insert([
          {
            user_id: testData.user_id,
            title: testData.title,
            subject: testData.subject,
            chapter: testData.chapter || null,
            total_questions: uniqueQuestions.length,
          },
        ])
        .select()
        .single();

      if (testError) throw databaseError(SCOPE, testError, 'Could not save the test.');
      if (test) {
        if (uniqueQuestions && uniqueQuestions.length > 0) {
          const questionRecords = uniqueQuestions.map((q) => ({
            test_id: test.id,
            question_text: q.question_text || q.question || q.text,
            options: q.options || [],
            correct_answer: q.correct_answer,
            explanation: q.explanation || null,
            topic: q.topic || null,
            difficulty: q.difficulty || 'medium',
          }));

          const { data: insertedQuestions, error: qError } = await supabaseAdminClient
            .from('questions')
            .insert(questionRecords)
            .select();

          if (qError) throw databaseError(SCOPE, qError, 'Could not save the questions.');
          test.questions = removeDuplicateQuestions(insertedQuestions);
          return test;
        }
        test.questions = [];
        return test;
      }
    }

    const newTest = {
      id: `test-${Date.now()}`,
      user_id: testData.user_id,
      title: testData.title,
      subject: testData.subject,
      chapter: testData.chapter || null,
      exam: testData.exam || null,
      total_questions: uniqueQuestions.length,
      created_at: new Date().toISOString(),
      questions: uniqueQuestions.map((q, idx) => ({
        id: `q-${Date.now()}-${idx}`,
        question_text: q.question_text || q.question || q.text,
        options: q.options || [],
        correct_answer: q.correct_answer,
        explanation: q.explanation || null,
        topic: q.topic || null,
        difficulty: q.difficulty || 'medium',
      })),
    };
    inMemoryStore.tests.push(newTest);
    return newTest;
  }

  async delete(id, userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      const idx = inMemoryStore.tests.findIndex((t) => t.id === id && t.user_id === userId);
      return idx !== -1 ? inMemoryStore.tests.splice(idx, 1)[0] : null;
    }

    const { data, error } = await supabaseAdminClient
      .from('tests')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .maybeSingle();

    if (error) throw databaseError(SCOPE, error, 'Could not delete the test.');
    return data || null;
  }
}

module.exports = new TestRepository();
