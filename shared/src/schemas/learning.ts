import { z } from 'zod';
import { OPTION_IDS } from './quiz';
import { objectIdSchema } from './users';

/**
 * Phase B: academic mastery and adaptive learning. Mastery is computed only from graded
 * teacher-assigned quizzes; practice, revision, reviews and flashcards never change it.
 */

export const MASTERY_LEVELS = ['not_started', 'weak', 'developing', 'mastered'] as const;
export type MasteryLevel = (typeof MASTERY_LEVELS)[number];

/* --------------------------------- Requests -------------------------------- */

export const startPracticeSchema = z.object({
  /** Limit practice to one subject (by name); omitted = all of the student's subjects. */
  subjectName: z.string().trim().min(1).max(120).optional(),
  questionCount: z.number().int().min(3).max(20).default(8),
});
export type StartPracticeInput = z.infer<typeof startPracticeSchema>;

export const startRevisionSchema = z.object({
  /** Look back this many days for wrong answers. */
  days: z.number().int().min(1).max(90).default(14),
  questionCount: z.number().int().min(3).max(20).default(8),
});
export type StartRevisionInput = z.infer<typeof startRevisionSchema>;

export const practiceAnswerSchema = z.object({
  /** Position of the item in the session; must be the current unanswered item. */
  index: z.number().int().min(0).max(50),
  selectedOptionId: z.enum(OPTION_IDS),
});

export const reviewAnswerSchema = z.object({ selectedOptionId: z.enum(OPTION_IDS) });

export const flashcardGradeSchema = z.object({ known: z.boolean() });

export const flashcardQuerySchema = z.object({
  subjectName: z.string().trim().max(120).optional(),
  topic: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const misconceptionQuerySchema = z.object({ classId: objectIdSchema.optional() });

/* --------------------------------- Responses ------------------------------- */

export const masteryRowSchema = z.object({
  subjectName: z.string(),
  topic: z.string(),
  /** 0–100, exponentially weighted accuracy. */
  mastery: z.number(),
  /** 0–1, grows with the number of answered questions. */
  confidence: z.number(),
  answered: z.number(),
  correct: z.number(),
  level: z.enum(MASTERY_LEVELS),
  lastPractisedAt: z.string().nullable(),
});
export type MasteryRow = z.infer<typeof masteryRowSchema>;

export const practiceQuestionSchema = z.object({
  index: z.number(),
  question: z.string(),
  options: z.array(z.object({ id: z.string(), text: z.string() })),
  topic: z.string(),
  difficulty: z.string(),
  subjectName: z.string().optional(),
  /** Present only after the item is answered. */
  result: z.object({ selectedOptionId: z.string(), isCorrect: z.boolean(), correctOptionId: z.string(), explanation: z.string() }).optional(),
});
export type PracticeQuestion = z.infer<typeof practiceQuestionSchema>;

export const practiceSessionViewSchema = z.object({
  id: z.string(),
  kind: z.enum(['adaptive', 'revision']),
  status: z.enum(['in_progress', 'completed']),
  title: z.string(),
  targetCount: z.number(),
  answered: z.number(),
  correct: z.number(),
  currentDifficulty: z.string(),
  items: z.array(practiceQuestionSchema),
  warnings: z.array(z.string()),
});
export type PracticeSessionView = z.infer<typeof practiceSessionViewSchema>;

export const reviewItemViewSchema = z.object({
  id: z.string(),
  question: z.string(),
  options: z.array(z.object({ id: z.string(), text: z.string() })),
  topic: z.string(),
  subjectName: z.string().optional(),
  dueDay: z.string(),
  repetitions: z.number(),
  intervalDays: z.number(),
});
export type ReviewItemView = z.infer<typeof reviewItemViewSchema>;

export const flashcardSchema = z.object({
  id: z.string(),
  front: z.string(),
  back: z.string(),
  explanation: z.string(),
  topic: z.string(),
  subjectName: z.string().optional(),
  /** True when the card is also in the student's review schedule. */
  scheduled: z.boolean(),
  dueDay: z.string().nullable(),
});
export type Flashcard = z.infer<typeof flashcardSchema>;

export const planItemSchema = z.object({
  kind: z.enum(['assignment', 'review', 'practice', 'revision']),
  title: z.string(),
  detail: z.string(),
  link: z.string(),
});
export const planDaySchema = z.object({ day: z.string(), items: z.array(planItemSchema) });
export type PlanDay = z.infer<typeof planDaySchema>;

export const recommendationSchema = z.object({
  text: z.string(),
  source: z.enum(['ai', 'fallback']),
  day: z.string(),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

export const misconceptionRowSchema = z.object({
  tag: z.string(),
  topic: z.string(),
  subjectName: z.string(),
  count: z.number(),
  students: z.number(),
  example: z.string(),
});
export type MisconceptionRow = z.infer<typeof misconceptionRowSchema>;

export const classMasteryRowSchema = z.object({
  subjectName: z.string(),
  topic: z.string(),
  averageMastery: z.number(),
  students: z.number(),
  weakStudents: z.number(),
});
export type ClassMasteryRow = z.infer<typeof classMasteryRowSchema>;
