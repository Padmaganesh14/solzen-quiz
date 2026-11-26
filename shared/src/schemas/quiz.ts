import { z } from 'zod';
import { objectIdSchema } from './users';

export const DIFFICULTIES = ['Easy', 'Medium', 'Hard'] as const;
export const difficultySchema = z.enum(DIFFICULTIES);
export type Difficulty = z.infer<typeof difficultySchema>;

export const OPTION_IDS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

/**
 * Common subjects offered in the quiz builder alongside the institution's own subjects, so a
 * teacher can pick one even before an administrator has set subjects up. Quizzes store the
 * subject by name; `subjectId` is only set when an institution subject is chosen.
 */
export const SUGGESTED_SUBJECTS = [
  'Biology',
  'Chemistry',
  'Computer Science',
  'C++ Programming',
  'Data Structures and Algorithms',
  'Economics',
  'English',
  'Geography',
  'History',
  'Java Programming',
  'Mathematics',
  'Physics',
  'Python Programming',
  'Web Development',
] as const;

export const SUBJECT_REQUIRED = 'Please select a subject';

export const questionOptionSchema = z.object({
  id: z.enum(OPTION_IDS),
  text: z.string().trim().min(1).max(500),
  /**
   * Short label of the misconception a wrong option represents (e.g. "adds denominators").
   * Teacher-only: never sent to students. Ignored on the correct option.
   */
  misconceptionTag: z.string().trim().max(80).optional(),
});

/** Normalises a misconception tag for grouping: trimmed, collapsed whitespace, lower case, at most 80 chars. */
export function normalizeMisconceptionTag(tag: string | null | undefined): string | undefined {
  const t = (tag ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80);
  return t ? t : undefined;
}

export const questionSchema = z
  .object({
    question: z.string().trim().min(8).max(1200),
    options: z.array(questionOptionSchema).min(2).max(6),
    correctOptionId: z.enum(OPTION_IDS),
    explanation: z.string().trim().min(20, 'Explanation is too short').max(1500),
    topic: z.string().trim().min(1).max(120),
    difficulty: difficultySchema,
    marks: z.number().min(0.25).max(100),
  })
  .superRefine((q, ctx) => {
    const ids = q.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Option ids must be unique' });
    }
    const texts = q.options.map((o) => o.text.trim().toLowerCase());
    if (new Set(texts).size !== texts.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Options must be distinct' });
    }
    if (!ids.includes(q.correctOptionId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['correctOptionId'],
        message: 'Correct option must be one of the options',
      });
    }
  });
export type QuestionInput = z.infer<typeof questionSchema>;

export const generationSourceSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('pdf'),
    materialId: objectIdSchema,
    pages: z.array(z.number().int().min(1).max(2000)).max(200).optional(),
  }),
  z.object({
    method: z.literal('topic'),
    topic: z.string().trim().min(2).max(160),
  }),
  z.object({
    method: z.literal('topics'),
    distribution: z.enum(['even', 'weighted']).default('even'),
    topics: z
      .array(z.object({ name: z.string().trim().min(2).max(160), weight: z.number().int().min(1).max(10).default(1) }))
      .min(2)
      .max(12),
  }),
]);
export type GenerationSource = z.infer<typeof generationSourceSchema>;

export const generationRequestSchema = z.object({
  subject: z.string({ error: SUBJECT_REQUIRED }).trim().min(1, SUBJECT_REQUIRED).max(80, 'Subject must be 80 characters or fewer'),
  source: generationSourceSchema,
  questionCount: z.number().int().min(1).max(50),
  difficulty: difficultySchema,
  questionType: z.literal('mcq_single').default('mcq_single'),
  optionCount: z.number().int().min(3).max(6).default(4),
  language: z.string().trim().min(2).max(40).default('English'),
  marksPerQuestion: z.number().min(0.25).max(100).default(1),
  instructions: z.string().trim().max(1000).optional(),
});
export type GenerationRequest = z.infer<typeof generationRequestSchema>;

export const quizSettingsSchema = z
  .object({
    title: z.string({ error: 'Enter a quiz title' }).trim().min(2, 'Enter a quiz title (at least 2 characters)').max(160, 'Title must be 160 characters or fewer'),
    subjectId: objectIdSchema.optional(),
    subjectName: z.string({ error: SUBJECT_REQUIRED }).trim().min(1, SUBJECT_REQUIRED).max(80, 'Subject must be 80 characters or fewer'),
    language: z.string().trim().min(2, 'Enter a language, e.g. English').max(40, 'Language must be 40 characters or fewer').default('English'),
    difficulty: difficultySchema.default('Medium'),
    marksPerQuestion: z.number({ error: 'Enter the marks per question' }).min(0.25, 'Marks per question must be at least 0.25').max(100, 'Marks per question can be at most 100').default(1),
    negativeMarking: z.number({ error: 'Enter negative marking (0 for none)' }).min(0, 'Negative marking cannot be below 0').max(100, 'Negative marking can be at most 100').default(0),
    durationMinutes: z.number({ error: 'Enter a time limit in minutes' }).int('Use whole minutes').min(1, 'Time limit must be at least 1 minute').max(600, 'Time limit can be at most 600 minutes').nullable().default(null),
    maxAttempts: z.number({ error: 'Enter the maximum attempts' }).int('Use a whole number of attempts').min(1, 'Allow at least 1 attempt').max(20, 'Allow at most 20 attempts').default(1),
    immediateFeedback: z.boolean().default(false),
    showCorrectAnswers: z.boolean().default(true),
    displayMode: z.enum(['one', 'list']).default('one'),
  })
  .refine((s) => s.negativeMarking <= s.marksPerQuestion, {
    path: ['negativeMarking'],
    message: 'Negative marking cannot exceed marks per question',
  });
export type QuizSettings = z.infer<typeof quizSettingsSchema>;

export const assignQuizSchema = z
  .object({
    classId: objectIdSchema,
    studentIds: z.array(objectIdSchema).max(500).optional(),
    startAt: z.coerce.date(),
    dueAt: z.coerce.date(),
  })
  .refine((v) => v.dueAt > v.startAt, { path: ['dueAt'], message: 'Due date must be after the start date' });
export type AssignQuizInput = z.infer<typeof assignQuizSchema>;

export const answerSchema = z.object({
  questionId: z.string().min(1).max(64),
  selectedOptionId: z.enum(OPTION_IDS).nullable(),
  lock: z.boolean().optional().default(false),
});

export const ASSIGNMENT_STATUSES = ['scheduled', 'published', 'in_progress', 'completed', 'closed'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number] | 'draft';
