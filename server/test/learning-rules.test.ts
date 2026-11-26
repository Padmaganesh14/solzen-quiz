import { describe, expect, it } from 'vitest';
import { computeMastery, masteryLevel, nextDifficulty, pickNext, seededRandom, sm2, startingDifficulty } from '../src/services/learning/algorithms';
import { buildPlan } from '../src/services/learning/planner';
import { buildClassPrompt, buildStudentPrompt, fallbackClass, fallbackStudent } from '../src/services/learning/recommendations';
import { validateQuestions } from '../src/services/ai/generation';
import { buildCacheKey, PROMPT_VERSION } from '../src/services/ai/normalize';

describe('mastery (exponentially weighted accuracy)', () => {
  it('is a plain average for the first four answers, then weights recent answers', () => {
    expect(computeMastery([1]).mastery).toBe(1);
    expect(computeMastery([1, 0]).mastery).toBe(0.5);
    expect(computeMastery([1, 0, 1, 1]).mastery).toBe(0.75);
    expect(computeMastery([1, 0, 1, 1, 0]).mastery).toBeCloseTo(0.5625, 6);
    // Recovery after early struggles: four wrong, then four right.
    expect(computeMastery([0, 0, 0, 0, 1, 1, 1, 1]).mastery).toBeCloseTo(0.68359375, 6);
    expect(computeMastery([]).mastery).toBe(0);
  });

  it('grows confidence with evidence', () => {
    expect(computeMastery([1, 1, 1]).confidence).toBeCloseTo(1 - Math.exp(-0.5), 6);
    expect(computeMastery(Array(6).fill(1)).confidence).toBeCloseTo(1 - Math.exp(-1), 6);
    expect(computeMastery(Array(30).fill(1)).confidence).toBeGreaterThan(0.99);
  });

  it('labels levels with an evidence threshold', () => {
    expect(masteryLevel({ mastery: 0.1, confidence: 0.3, answered: 2 })).toBe('not_started');
    expect(masteryLevel({ mastery: 0.4, confidence: 0.4, answered: 3 })).toBe('weak');
    expect(masteryLevel({ mastery: 0.7, confidence: 0.6, answered: 8 })).toBe('developing');
    expect(masteryLevel({ mastery: 0.9, confidence: 0.4, answered: 3 })).toBe('developing'); // not enough confidence
    expect(masteryLevel({ mastery: 0.9, confidence: 0.7, answered: 8 })).toBe('mastered');
  });
});

describe('SM-2 scheduling', () => {
  const start = { easiness: 2.5, repetitions: 0, intervalDays: 0 };

  it('follows the 1, 6, round(interval × EF) progression for good answers', () => {
    const a = sm2(start, 4);
    expect(a).toEqual({ easiness: 2.5, repetitions: 1, intervalDays: 1 });
    const b = sm2(a, 4);
    expect(b).toEqual({ easiness: 2.5, repetitions: 2, intervalDays: 6 });
    const c = sm2(b, 4);
    expect(c).toEqual({ easiness: 2.5, repetitions: 3, intervalDays: 15 });
    const d = sm2(c, 5);
    expect(d.easiness).toBeCloseTo(2.6, 10);
    expect(d.intervalDays).toBe(38); // round(15 × 2.5)
  });

  it('restarts on a lapse and lowers easiness, never below 1.3', () => {
    const lapsed = sm2({ easiness: 2.5, repetitions: 3, intervalDays: 15 }, 1);
    expect(lapsed.repetitions).toBe(0);
    expect(lapsed.intervalDays).toBe(1);
    expect(lapsed.easiness).toBeCloseTo(1.96, 10);
    let s = start;
    for (let i = 0; i < 10; i++) s = sm2(s, 0);
    expect(s.easiness).toBe(1.3);
  });
});

describe('adaptive selection', () => {
  const pool = [
    ...['Easy', 'Medium', 'Hard'].flatMap((d) => [1, 2].map((n) => ({ questionHash: `frac-${d}-${n}`, topic: 'Fractions', topicKey: 'fractions', difficulty: d }))),
    ...['Easy', 'Medium', 'Hard'].flatMap((d) => [1, 2].map((n) => ({ questionHash: `geo-${d}-${n}`, topic: 'Geometry', topicKey: 'geometry', difficulty: d }))),
  ];
  const mastery = new Map([
    ['fractions', 0.1],
    ['geometry', 0.95],
  ]);

  it('steps difficulty up after a correct answer and down after a wrong one', () => {
    expect(nextDifficulty('Medium', true)).toBe('Hard');
    expect(nextDifficulty('Hard', true)).toBe('Hard');
    expect(nextDifficulty('Medium', false)).toBe('Easy');
    expect(nextDifficulty('Easy', false)).toBe('Easy');
    expect(startingDifficulty(0.2)).toBe('Easy');
    expect(startingDifficulty(0.5)).toBe('Medium');
    expect(startingDifficulty(0.9)).toBe('Hard');
  });

  it('favours low-mastery topics and the closest difficulty, without repeats', () => {
    let weakPicks = 0;
    for (let i = 0; i < 400; i++) {
      const q = pickNext(pool, new Set(), mastery, 'Hard', `seed-${i}`)!;
      if (q.topicKey === 'fractions') weakPicks++;
      expect(q.difficulty).toBe('Hard');
    }
    // Weights 1.05 vs 0.20: the weak topic should be chosen ~84% of the time.
    expect(weakPicks / 400).toBeGreaterThan(0.75);
    const used = new Set(pool.filter((q) => q.topicKey === 'fractions').map((q) => q.questionHash));
    const next = pickNext(pool, used, mastery, 'Easy', 'x')!;
    expect(next.topicKey).toBe('geometry');
    expect(pickNext(pool, new Set(pool.map((q) => q.questionHash)), mastery, 'Easy', 'x')).toBeNull();
    expect(pickNext(pool, new Set(), mastery, 'Medium', 'same')).toEqual(pickNext(pool, new Set(), mastery, 'Medium', 'same'));
    expect(seededRandom('a')).not.toBe(seededRandom('b'));
  });
});

describe('study planner', () => {
  it('places work the day before it is due, schedules reviews and fills light days with weak topics', () => {
    const plan = buildPlan({
      today: '2026-11-23',
      assignments: [
        { id: 'a1', title: 'Fractions quiz', dueDay: '2026-11-25' },
        { id: 'a2', title: 'Due today', dueDay: '2026-11-23' },
      ],
      reviewsByDay: new Map([['2026-11-23', 4], ['2026-11-26', 2]]),
      weakTopics: ['Fractions', 'Ratios'],
      hasRecentMistakes: true,
    });
    expect(plan).toHaveLength(7);
    expect(plan[2].items.some((i) => i.title === 'Fractions quiz')).toBe(false);
    expect(plan[1].items.find((i) => i.kind === 'assignment')?.title).toBe('Fractions quiz');
    expect(plan[0].items.map((i) => i.kind)).toEqual(expect.arrayContaining(['assignment', 'review']));
    expect(plan[3].items.find((i) => i.kind === 'review')?.title).toBe('Review 2 questions');
    expect(plan.flatMap((d) => d.items).filter((i) => i.kind === 'practice').map((i) => i.title)).toEqual(expect.arrayContaining(['Practise Fractions', 'Practise Ratios']));
    expect(plan.flatMap((d) => d.items).filter((i) => i.kind === 'revision')).toHaveLength(1);
    for (const d of plan) expect(d.items.length).toBeLessThanOrEqual(4);
  });
});

describe('recommendation prompts', () => {
  it('contain only aggregated numbers and fall back to rules without AI', () => {
    const student = buildStudentPrompt({ topics: [{ subjectName: 'Mathematics', topic: 'Fractions', mastery: 42, confidence: 0.6, answered: 9 }], dueReviews: 3, upcomingDeadlines: 1 });
    expect(student.user).toContain('Fractions (Mathematics): mastery 42%');
    expect(student.user).not.toMatch(/[a-f0-9]{24}|@/);
    expect(fallbackStudent({ topics: [{ subjectName: 'Mathematics', topic: 'Fractions', mastery: 42, confidence: 0.6, answered: 9 }], dueReviews: 3, upcomingDeadlines: 1 })).toMatch(/3 due reviews.*Fractions.*42%/);
    const klass = buildClassPrompt({ students: 20, topics: [{ subjectName: 'Science', topic: 'Forces', averageMastery: 38, students: 18, weakStudents: 12 }], misconceptions: [{ topic: 'Forces', tag: 'heavier falls faster', count: 9 }] });
    expect(klass.user).toContain('12 of 18 assessed students');
    expect(fallbackClass({ students: 20, topics: [{ subjectName: 'Science', topic: 'Forces', averageMastery: 38, students: 18, weakStudents: 12 }], misconceptions: [{ topic: 'Forces', tag: 'heavier falls faster', count: 9 }] })).toContain('heavier falls faster');
  });
});

describe('misconception tags in generation', () => {
  it('keeps normalised tags on wrong options only and is part of a new prompt version', () => {
    const { valid } = validateQuestions(
      [
        {
          question: 'What is 1/2 + 1/3 as a single fraction?',
          options: [
            { id: 'A', text: '5/6', misconceptionTag: 'should not be kept' },
            { id: 'B', text: '2/5', misconceptionTag: '  Adds   Numerators AND denominators ' },
            { id: 'C', text: '1/6', misconceptionTag: '' },
            { id: 'D', text: '2/6', misconceptionTag: 'multiplies denominators only' },
          ],
          correctOptionId: 'A',
          explanation: 'Use a common denominator of 6: 3/6 + 2/6 = 5/6.',
          topic: 'Fractions',
        },
      ],
      { optionCount: 4, difficulty: 'Medium', topics: ['Fractions'] },
    );
    expect(valid[0].options.map((o) => o.misconceptionTag)).toEqual([undefined, 'adds numerators and denominators', undefined, 'multiplies denominators only']);
    expect(PROMPT_VERSION).toBe('mcq-v2');
    const req = { subject: 'Maths', source: { method: 'topic' as const, topic: 'Fractions' }, questionCount: 4, difficulty: 'Medium' as const, questionType: 'mcq_single' as const, optionCount: 4, language: 'English', marksPerQuestion: 1 };
    const key = buildCacheKey({ request: req, topics: [{ name: 'Fractions', count: 4 }], model: 'm', temperature: 0.4, cacheVersion: 1 });
    expect(key).toMatch(/^[a-f0-9]{64}$/);
  });
});
