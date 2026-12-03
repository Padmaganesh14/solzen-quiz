import type { Types } from 'mongoose';
import { Class, DailyProblemResponse, Institution, QuizAttempt } from '../models';
import { addDays, dailyProblemFor, dayKey, onAttemptGraded, onDailyProblemAnswered } from '../services/gamification';
import { onAttemptGradedLearning } from '../services/learning';
import { ReviewItem } from '../models';

/*
 * Development-only: replays the seeded history through the real award hooks, and adds a week of
 * Problem-of-the-Day answers, so the demo student has XP, a level, a streak, badges, missions,
 * academic mastery and a review queue.
 */

export async function seedGamification(institutionId: Types.ObjectId, classId: Types.ObjectId, studentIds: Types.ObjectId[], potdDays = 6) {
  const inst = await Institution.findById(institutionId).select('timezone').lean();
  const tz = inst?.timezone ?? 'Asia/Kolkata';
  const klass = await Class.findById(classId).select('name subjectIds').lean();
  if (!klass) return;
  const today = dayKey(new Date(), tz);

  const events: Array<{ at: Date; run: () => Promise<unknown> }> = [];
  const attempts = await QuizAttempt.find({ institutionId, status: 'submitted', studentId: { $in: studentIds } }).select('_id submittedAt').lean();
  // Same post-grading hooks as finalize(): mastery + review schedule, then XP.
  for (const a of attempts) events.push({ at: a.submittedAt!, run: async () => { await onAttemptGradedLearning(a); await onAttemptGraded(a); } });

  // Problems of the Day for the last `potdDays` days (not today, so the demo student can answer it live).
  for (let back = potdDays; back >= 1; back--) {
    const day = addDays(today, -back);
    const dp = await dailyProblemFor(institutionId, klass, day, true);
    if (!dp) continue;
    for (const [i, studentId] of studentIds.entries()) {
      // The first student answers every day (a 6-day streak); others answer some days.
      if (i > 0 && (back + i) % 3 === 0) continue;
      const selected = (back + i) % 4 === 0 ? dp.options.find((o) => o.id !== dp.correctOptionId)!.id : dp.correctOptionId;
      // Mid-morning local time; the demo institutions use Asia/Kolkata.
      const answeredAt = new Date(`${day}T${String(8 + (i % 13)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}:00+05:30`);
      // Never overwrite (or collide with) a real answer the student already gave that day.
      if (await DailyProblemResponse.exists({ studentId, dailyProblemId: dp._id })) continue;
      const response = await DailyProblemResponse.create({ institutionId, dailyProblemId: dp._id, classId, studentId, day, selectedOptionId: selected, isCorrect: selected === dp.correctOptionId, answeredAt });
      events.push({ at: answeredAt, run: () => onDailyProblemAnswered(response) });
    }
  }

  // Chronological replay so streaks, missions and badges unfold as they would have.
  events.sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const e of events) await e.run();

  // Demo: the first student's missed questions are due for review today.
  if (studentIds[0]) await ReviewItem.updateMany({ institutionId, studentId: studentIds[0] }, { dueDay: today });
}
