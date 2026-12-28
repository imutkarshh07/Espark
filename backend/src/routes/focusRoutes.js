const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const focusSessionRepository = require('../repositories/focusSessionRepository');
const attemptRepository = require('../repositories/attemptRepository');
const { successResponse } = require('../utils/response');

const router = express.Router();
router.use(authMiddleware);

/**
 * Consecutive-day streak across focus sessions and completed attempts.
 * Pure function so the leaderboard can reuse it.
 */
function calculateUserStreak(sessions = [], attempts = []) {
  const dateSet = new Set();
  sessions.forEach((s) => {
    if (s.created_at) dateSet.add(new Date(s.created_at).toISOString().slice(0, 10));
  });
  attempts.forEach((a) => {
    if (a.completed_at || a.started_at) {
      dateSet.add(new Date(a.completed_at || a.started_at).toISOString().slice(0, 10));
    }
  });

  if (dateSet.size === 0) return 0;

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const yesterdayStr = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  if (!dateSet.has(todayStr) && !dateSet.has(yesterdayStr)) return 0;

  let streak = 0;
  let checkDate = dateSet.has(todayStr) ? today : new Date(Date.now() - 86400000);
  while (dateSet.has(checkDate.toISOString().slice(0, 10))) {
    streak += 1;
    checkDate = new Date(checkDate.getTime() - 86400000);
  }
  return streak;
}

function summarise(sessions, attempts) {
  const totalSeconds = sessions.reduce((acc, s) => acc + (s.duration_seconds || 0), 0);
  return {
    totalHours: +(totalSeconds / 3600).toFixed(1),
    sessionsCompleted: sessions.length,
    streakDays: calculateUserStreak(sessions, attempts),
  };
}

router.post('/sessions', async (req, res, next) => {
  try {
    const userId = req.user.id;
    const { durationSeconds, durationMinutes, subject = 'Physics', completed = true, timerOption = '25m' } = req.body;

    const sec = Math.max(1, parseInt(durationSeconds != null ? durationSeconds : (durationMinutes ? durationMinutes * 60 : 1500), 10));
    const min = Math.max(1, Math.round(sec / 60));

    const sessionRecord = await focusSessionRepository.create({
      id: `foc-${Date.now()}`,
      user_id: userId,
      duration_seconds: sec,
      duration_minutes: min,
      subject: subject || 'General',
      completed: !!completed,
      timer_option: timerOption || `${min}m`,
      created_at: new Date().toISOString(),
    });

    const [sessions, attempts] = await Promise.all([
      focusSessionRepository.getByUser(userId),
      attemptRepository.getByUser(userId),
    ]);

    return successResponse(
      res,
      { session: sessionRecord, stats: summarise(sessions, attempts) },
      201,
      'Focus session recorded successfully'
    );
  } catch (err) {
    next(err);
  }
});

router.get('/stats', async (req, res, next) => {
  try {
    const userId = req.user.id;
    const [sessions, attempts] = await Promise.all([
      focusSessionRepository.getByUser(userId),
      attemptRepository.getByUser(userId),
    ]);

    return successResponse(res, {
      ...summarise(sessions, attempts),
      recentSessions: sessions.slice(-5),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.calculateUserStreak = calculateUserStreak;
