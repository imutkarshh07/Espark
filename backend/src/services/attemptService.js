const attemptRepository = require('../repositories/attemptRepository');
const testRepository = require('../repositories/testRepository');
const mistakeRepository = require('../repositories/mistakeRepository');
const insightRepository = require('../repositories/insightRepository');
const ragService = require('./ragService');
const logger = require('../utils/logger');

function checkIsCorrect(selectedAnswer, question) {
  if (!selectedAnswer || !question) return false;
  const cleanSel = String(selectedAnswer).replace(/\s*\(Correct\)\s*/gi, '').trim().toLowerCase();
  const cleanCorr = String(question.correct_answer || '').replace(/\s*\(Correct\)\s*/gi, '').trim().toLowerCase();

  if (cleanSel.length > 0 && cleanSel === cleanCorr) return true;

  // Check if correct_answer is a letter (A, B, C, D) corresponding to the selected option
  const options = Array.isArray(question.options) ? question.options : [];
  const letters = ['a', 'b', 'c', 'd', 'e'];
  const selIndex = options.findIndex((opt) => String(opt).replace(/\s*\(Correct\)\s*/gi, '').trim().toLowerCase() === cleanSel);

  if (selIndex >= 0) {
    const selLetter = letters[selIndex];
    if (
      cleanCorr === selLetter ||
      cleanCorr === `option ${selLetter}` ||
      cleanCorr === `(${selLetter})` ||
      cleanCorr === `${selLetter}.` ||
      cleanCorr === `${selLetter})`
    ) {
      return true;
    }
  }

  // Check term match (if option has format Term: Definition)
  const selTerm = cleanSel.includes(':') ? cleanSel.split(':')[0].trim() : cleanSel;
  const corrTerm = cleanCorr.includes(':') ? cleanCorr.split(':')[0].trim() : cleanCorr;
  if (selTerm === cleanCorr || cleanSel === corrTerm || (selTerm && corrTerm && selTerm === corrTerm)) {
    return true;
  }

  // Strip leading option letter (e.g. "A. ..." vs "...")
  const strippedSel = cleanSel.replace(/^[a-e]\s*[.):-]\s*/i, '').trim();
  const strippedCorr = cleanCorr.replace(/^[a-e]\s*[.):-]\s*/i, '').trim();
  if (strippedSel && strippedCorr && strippedSel === strippedCorr) {
    return true;
  }

  return false;
}

class AttemptService {
  async listAttempts(userId) {
    return await attemptRepository.getByUser(userId);
  }

  async getAttempt(id, userId) {
    const attempt = await attemptRepository.getById(id, userId);
    if (!attempt) {
      const err = new Error('Attempt not found or access denied.');
      err.statusCode = 404;
      err.code = 'ATTEMPT_NOT_FOUND';
      throw err;
    }
    return attempt;
  }

  async startAttempt(userId, testId) {
    // Verify test exists and belongs to user
    const test = await testRepository.getById(testId, userId);
    if (!test) {
      const err = new Error('Test not found or access denied.');
      err.statusCode = 404;
      err.code = 'TEST_NOT_FOUND';
      throw err;
    }

    return await attemptRepository.create(userId, testId);
  }

  async recordAnswer(userId, attemptId, { questionId, selectedAnswer, timeTaken = 0 }) {
    const attempt = await this.getAttempt(attemptId, userId);
    
    // Find the question to determine correctness
    const test = await testRepository.getById(attempt.test_id, userId);
    const question = test.questions.find((q) => q.id === questionId);
    
    if (!question) {
      const err = new Error('Question not found in this test.');
      err.statusCode = 404;
      err.code = 'QUESTION_NOT_FOUND';
      throw err;
    }

    const isCorrect = checkIsCorrect(selectedAnswer, question);

    return await attemptRepository.recordAnswer(
      attemptId,
      questionId,
      selectedAnswer,
      isCorrect,
      timeTaken
    );
  }

  async completeAttempt(userId, attemptId, submittedAnswers = [], { waitForDiagnosis = false } = {}) {
    const attempt = await this.getAttempt(attemptId, userId);
    const test = await testRepository.getById(attempt.test_id, userId);
    const questions = test?.questions || [];

    // 1. Record every submitted answer
    const answerMap = new Map();
    if (Array.isArray(submittedAnswers) && submittedAnswers.length > 0) {
      for (const ans of submittedAnswers) {
        if (!ans || !ans.question_id) continue;
        const question = questions.find((q) => q.id === ans.question_id);
        const isCorrect = checkIsCorrect(ans.selected_answer, question);

        answerMap.set(ans.question_id, {
          question_id: ans.question_id,
          selected_answer: ans.selected_answer,
          is_correct: isCorrect,
          time_taken: ans.time_taken || 0,
          question,
        });

        await attemptRepository.recordAnswer(
          attemptId,
          ans.question_id,
          ans.selected_answer,
          isCorrect,
          ans.time_taken || 0
        );
      }
    }

    // 2. Fold in answers recorded one-by-one before submission
    const refreshedAttempt = await attemptRepository.getById(attemptId, userId);
    for (const ans of refreshedAttempt.answers || []) {
      if (ans && ans.question_id && !answerMap.has(ans.question_id)) {
        const question = questions.find((q) => q.id === ans.question_id) || ans.questions;
        answerMap.set(ans.question_id, { ...ans, question });
      }
    }

    // 3. Score
    let correctCount = 0;
    const wrongAnswers = [];
    for (const item of answerMap.values()) {
      if (item.is_correct) {
        correctCount += 1;
      } else if (item.question) {
        wrongAnswers.push(item);
      }
    }

    const totalQuestions = Math.max(questions.length, answerMap.size, 1);
    const scorePercentage = Math.round((correctCount / totalQuestions) * 100);
    await attemptRepository.completeAttempt(attemptId, scorePercentage);

    // 4. Every wrong answer becomes a real mistake row, explicitly pending a
    //    real diagnosis. Nothing is invented to fill the gap.
    const pending = [];
    for (const item of wrongAnswers) {
      const record = await this.createPendingMistake(userId, attemptId, item, test);
      pending.push({ mistake: record, item, test });
    }

    // 5. Diagnose each one with Gemini through the RAG service. This runs in the
    //    background so completing a test stays fast; each row moves to
    //    diagnosed/failed on its own and the UI shows the real state.
    const diagnosisRun = this.diagnoseAll(pending);

    if (waitForDiagnosis) {
      await diagnosisRun;
      const refreshed = await Promise.all(
        pending.map((entry) => mistakeRepository.getById(entry.mistake.id, userId))
      );
      return this.buildResult(attemptId, scorePercentage, totalQuestions, correctCount, refreshed);
    }

    diagnosisRun.catch((err) => {
      logger.error('[AttemptService] Background diagnosis run failed:', err.message);
    });

    return this.buildResult(attemptId, scorePercentage, totalQuestions, correctCount, pending.map((p) => p.mistake));
  }

  buildResult(attemptId, scorePercentage, totalQuestions, correctCount, mistakes) {
    const diagnosed = mistakes.filter((m) => m && m.diagnosis_status === 'diagnosed').length;
    const failed = mistakes.filter((m) => m && m.diagnosis_status === 'failed').length;
    return {
      attempt_id: attemptId,
      score: scorePercentage,
      total_questions: totalQuestions,
      correct_answers: correctCount,
      wrong_answers: totalQuestions - correctCount,
      mistakes,
      diagnosis: {
        total: mistakes.length,
        diagnosed,
        failed,
        pending: mistakes.length - diagnosed - failed,
      },
    };
  }

  async createPendingMistake(userId, attemptId, item, test) {
    const question = item.question || {};
    const record = await mistakeRepository.create({
      user_id: userId,
      attempt_id: attemptId,
      question_id: question.id,
      // 'unknown' is the honest category until a real diagnosis arrives.
      category: 'unknown',
      reason: null,
      student_answer: item.selected_answer,
      correct_answer: question.correct_answer,
      confidence: null,
      diagnosis_status: 'pending',
      diagnosis_error: null,
    });
    // Attached for the response only; not a stored column.
    record.questions = {
      id: question.id,
      question_text: question.question_text,
      options: question.options,
      correct_answer: question.correct_answer,
      explanation: question.explanation,
      topic: question.topic,
    };
    return record;
  }

  async diagnoseAll(entries, concurrency = 2) {
    const queue = [...entries];
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length > 0) {
        const entry = queue.shift();
        try {
          await this.diagnoseMistake(entry);
        } catch (err) {
          logger.error(`[AttemptService] Diagnosis bookkeeping failed for mistake ${entry.mistake.id}:`, err.message);
        }
      }
    });
    await Promise.all(workers);
  }

  async diagnoseMistake({ mistake, item, test }) {
    const question = item.question || {};
    try {
      const diagnosis = await ragService.analyzeMistake({
        userId: mistake.user_id,
        mistake: {
          question: question.question_text,
          student_answer: item.selected_answer,
          correct_answer: question.correct_answer,
          topic: question.topic || test.subject,
          subject: test.subject,
          chapter: test.chapter,
        },
      });

      const updated = await mistakeRepository.updateDiagnosis(mistake.id, {
        category: diagnosis.category,
        reason: diagnosis.reason,
        confidence: diagnosis.confidence,
        diagnosis_status: 'diagnosed',
        diagnosis_error: null,
      });

      const insight = await insightRepository.create(
        {
          user_id: mistake.user_id,
          mistake_id: mistake.id,
          diagnosis: diagnosis.reason,
          explanation: diagnosis.explanation,
          recommended_action: diagnosis.recommended_action,
        },
        diagnosis.practice_questions || []
      );

      Object.assign(mistake, updated, { insight, questions: mistake.questions });
      return mistake;
    } catch (err) {
      logger.warn(
        `[AttemptService] Real AI diagnosis unavailable for question ${question.id}: ${err.message}`
      );
      const updated = await mistakeRepository.updateDiagnosis(mistake.id, {
        diagnosis_status: 'failed',
        diagnosis_error: err.message,
      });
      Object.assign(mistake, updated, { questions: mistake.questions });
      return mistake;
    }
  }

  /**
   * Re-run the AI diagnosis for one mistake (used by POST /api/mistakes/:id/diagnose).
   */
  async retryDiagnosis(mistakeId, userId) {
    const mistake = await mistakeRepository.getById(mistakeId, userId);
    if (!mistake) {
      const err = new Error('Mistake record not found or access denied.');
      err.statusCode = 404;
      err.code = 'MISTAKE_NOT_FOUND';
      throw err;
    }

    const attempt = await attemptRepository.getById(mistake.attempt_id, userId);
    const test = await testRepository.getById(attempt.test_id, userId);
    const question = (test?.questions || []).find((q) => q.id === mistake.question_id)
      || mistake.questions;

    if (!question) {
      const err = new Error('The question for this mistake no longer exists.');
      err.statusCode = 409;
      err.code = 'QUESTION_NOT_FOUND';
      throw err;
    }

    const item = {
      question,
      selected_answer: mistake.student_answer,
    };

    await this.diagnoseMistake({ mistake, item, test });

    const refreshed = await mistakeRepository.getById(mistakeId, userId);
    if (refreshed && refreshed.diagnosis_status === 'failed') {
      const err = new Error(refreshed.diagnosis_error || 'The AI diagnosis failed. Please try again.');
      err.statusCode = 503;
      err.code = 'AI_DIAGNOSIS_FAILED';
      throw err;
    }
    return refreshed;
  }
}

module.exports = new AttemptService();
