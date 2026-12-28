const attemptService = require('../src/services/attemptService');
const ragService = require('../src/services/ragService');
const attemptRepository = require('../src/repositories/attemptRepository');
const testRepository = require('../src/repositories/testRepository');
const mistakeRepository = require('../src/repositories/mistakeRepository');
const insightRepository = require('../src/repositories/insightRepository');

jest.mock('../src/repositories/attemptRepository');
jest.mock('../src/repositories/testRepository');
jest.mock('../src/repositories/mistakeRepository');
jest.mock('../src/repositories/insightRepository');

const QUESTIONS = [1, 2, 3, 4, 5].map((n) => ({
  id: `q${n}`,
  question_text: `Question ${n}?`,
  options: ['right', 'wrong', 'other', 'none'],
  correct_answer: 'right',
  explanation: `Explanation ${n}`,
  topic: 'Kinematics',
}));

function primeRepositories() {
  const answers = [];
  attemptRepository.getById.mockImplementation(async () => ({
    id: 'att-1',
    user_id: 'user-1',
    test_id: 'test-1',
    answers,
  }));
  attemptRepository.recordAnswer.mockImplementation(async (attemptId, questionId, selected) => {
    const row = { attempt_id: attemptId, question_id: questionId, selected_answer: selected };
    answers.push(row);
    return row;
  });
  attemptRepository.completeAttempt.mockResolvedValue({ id: 'att-1', score: 0 });

  testRepository.getById.mockResolvedValue({
    id: 'test-1',
    user_id: 'user-1',
    subject: 'Physics',
    chapter: 'Kinematics',
    questions: QUESTIONS,
  });

  const rows = new Map();
  let seq = 0;
  mistakeRepository.create.mockImplementation(async (data) => {
    seq += 1;
    const row = { id: `mst-${seq}`, created_at: new Date().toISOString(), ...data };
    rows.set(row.id, row);
    return row;
  });
  mistakeRepository.updateDiagnosis.mockImplementation(async (id, updates) => {
    const row = { ...rows.get(id), ...updates };
    rows.set(id, row);
    return row;
  });
  mistakeRepository.getById.mockImplementation(async (id) => rows.get(id) || null);

  insightRepository.create.mockImplementation(async (data, practiceQuestions = []) => ({
    id: `ins-${data.mistake_id}`,
    ...data,
    practice_questions: practiceQuestions,
  }));

  return { rows };
}

const WRONG_ANSWERS = QUESTIONS.map((q) => ({
  question_id: q.id,
  selected_answer: 'wrong',
  time_taken: 10,
}));

describe('Mistake diagnosis', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    primeRepositories();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('records every wrong answer as pending with no invented reason', async () => {
    jest.spyOn(ragService, 'analyzeMistake').mockRejectedValue(
      Object.assign(new Error('AI offline'), { code: 'AI_DIAGNOSIS_FAILED', statusCode: 503 })
    );

    const result = await attemptService.completeAttempt('user-1', 'att-1', WRONG_ANSWERS, {
      waitForDiagnosis: true,
    });

    expect(result.mistakes).toHaveLength(5);
    for (const mistake of result.mistakes) {
      expect(mistake.category).toBe('unknown');
      expect(mistake.reason).toBeNull();
      expect(mistake.diagnosis_status).toBe('failed');
      expect(mistake.diagnosis_error).toContain('AI offline');
    }
    // A failed diagnosis must not create a fabricated insight.
    expect(insightRepository.create).not.toHaveBeenCalled();
    expect(result.diagnosis).toEqual({ total: 5, diagnosed: 0, failed: 5, pending: 0 });
  });

  it('stores the real model diagnosis for every wrong answer, not just the first three', async () => {
    let call = 0;
    jest.spyOn(ragService, 'analyzeMistake').mockImplementation(async ({ mistake }) => {
      call += 1;
      return {
        category: call % 2 === 0 ? 'calculation' : 'conceptual',
        confidence: 0.9,
        reason: `Real reason ${call} for ${mistake.question}`,
        explanation: `Real explanation ${call}`,
        recommended_action: `Action ${call}`,
        practice_questions: [],
      };
    });

    const result = await attemptService.completeAttempt('user-1', 'att-1', WRONG_ANSWERS, {
      waitForDiagnosis: true,
    });

    expect(ragService.analyzeMistake).toHaveBeenCalledTimes(5);
    expect(result.mistakes).toHaveLength(5);
    for (const mistake of result.mistakes) {
      expect(mistake.diagnosis_status).toBe('diagnosed');
      expect(mistake.reason).toMatch(/^Real reason \d for Question \d\?$/);
      expect(mistake.confidence).toBe(0.9);
    }
    expect(insightRepository.create).toHaveBeenCalledTimes(5);
    expect(result.diagnosis).toEqual({ total: 5, diagnosed: 5, failed: 0, pending: 0 });
  });

  it('keeps completing a test fast: rows start pending and are diagnosed in the background', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    jest.spyOn(ragService, 'analyzeMistake').mockImplementation(async () => {
      await gate;
      return {
        category: 'memory',
        confidence: 0.8,
        reason: 'Forgot the sign convention.',
        explanation: 'Sign conventions flip when the axis is reversed.',
        recommended_action: 'Rewrite the sign convention table.',
        practice_questions: [],
      };
    });

    const result = await attemptService.completeAttempt('user-1', 'att-1', WRONG_ANSWERS);
    expect(result.diagnosis.pending).toBe(5);
    expect(result.mistakes.every((m) => m.diagnosis_status === 'pending')).toBe(true);

    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});
