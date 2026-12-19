import { z } from 'zod';
import { objectIdSchema } from './users';
import { MAX_NUMERIC_ANSWER, numericSpecSchema, numericText, type NumericSpec } from '../numeric';
import { CLASS_BANDS, confidenceSchema, contentLanguageSchema, type ClassBand } from './feedback';

export const DIFFICULTIES = ['Easy', 'Medium', 'Hard'] as const;
export const difficultySchema = z.enum(DIFFICULTIES);
export type Difficulty = z.infer<typeof difficultySchema>;

/** A whole quiz can also be Mixed: 30% easy, 50% medium, 20% hard (requirements v1.0, Section 3). Each question still has one difficulty. */
export const QUIZ_DIFFICULTIES = [...DIFFICULTIES, 'Mixed'] as const;
export const quizDifficultySchema = z.enum(QUIZ_DIFFICULTIES);
export type QuizDifficulty = z.infer<typeof quizDifficultySchema>;
export type DifficultyMix = Record<Difficulty, number>;
export const DIFFICULTY_MIX: DifficultyMix = { Easy: 0.3, Medium: 0.5, Hard: 0.2 };

/** Splits a number of questions by the default mix. Rounding favours the largest remainder, then Medium. */
export function mixCounts(total: number): DifficultyMix {
  const order: Difficulty[] = ['Medium', 'Easy', 'Hard'];
  const raw = (d: Difficulty) => Math.round(DIFFICULTY_MIX[d] * total * 1e6) / 1e6;
  const out: DifficultyMix = { Easy: Math.floor(raw('Easy')), Medium: Math.floor(raw('Medium')), Hard: Math.floor(raw('Hard')) };
  let left = total - out.Easy - out.Medium - out.Hard;
  for (const d of [...order].sort((a, b) => (raw(b) % 1) - (raw(a) % 1) || order.indexOf(a) - order.indexOf(b))) if (left-- > 0) out[d]++;
  return out;
}

export const OPTION_IDS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export type OptionId = (typeof OPTION_IDS)[number];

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

export const BLOOM_LEVELS = ['remember', 'understand', 'apply', 'analyse'] as const;
export type BloomLevel = (typeof BLOOM_LEVELS)[number];

/** Details the AI adds to every question (requirements v1.0, Section 3). Teacher-only, and missing on older questions. */
const questionDetailsShape = {
  /** Free text until the concept map exists (Phase 3). */
  conceptTag: z.string().trim().max(80).optional(),
  bloomLevel: z.enum(BLOOM_LEVELS).optional(),
  classBand: z.enum(CLASS_BANDS).optional(),
  /** Page of the teacher's file the question is based on. */
  sourcePage: z.number().int().min(1).max(5000).optional(),
  /** Numeric questions only: the answer is typed, not chosen. */
  numeric: numericSpecSchema.optional(),
};
export interface QuestionDetails {
  conceptTag?: string;
  bloomLevel?: BloomLevel;
  classBand?: ClassBand;
  sourcePage?: number;
  numeric?: NumericSpec;
}
/** The details that are set, for copying a question between the bank, a quiz and the teacher's screen. */
export function questionDetails(q: { conceptTag?: string | null; bloomLevel?: string | null; classBand?: string | null; sourcePage?: number | null; numeric?: NumericSpec | null }): QuestionDetails {
  return {
    ...(q.conceptTag ? { conceptTag: q.conceptTag } : {}),
    ...(q.bloomLevel ? { bloomLevel: q.bloomLevel as BloomLevel } : {}),
    ...(q.classBand ? { classBand: q.classBand as ClassBand } : {}),
    ...(q.sourcePage ? { sourcePage: q.sourcePage } : {}),
    ...(q.numeric?.answer ? { numeric: { answer: q.numeric.answer, ...(q.numeric.tolerance ? { tolerance: q.numeric.tolerance } : {}), ...(q.numeric.unit ? { unit: q.numeric.unit } : {}), ...(q.numeric.unitRequired ? { unitRequired: true } : {}) } } : {}),
  };
}

export const questionSchema = z
  .object({
    question: z.string().trim().min(8).max(1200),
    /** Ignored for numeric questions, which get one option holding the answer. */
    options: z.array(questionOptionSchema).max(6).default([]),
    correctOptionId: z.enum(OPTION_IDS).default('A'),
    explanation: z.string().trim().min(20, 'Explanation is too short').max(1500),
    topic: z.string().trim().min(1).max(120),
    difficulty: difficultySchema,
    marks: z.number().min(0.25).max(100),
    ...questionDetailsShape,
  })
  .superRefine((q, ctx) => {
    if (q.numeric) return;
    if (q.options.length < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Add at least 2 options' });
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
  })
  .transform((q) => (q.numeric ? { ...q, options: [{ id: 'A' as const, text: numericText(q.numeric) } as z.infer<typeof questionOptionSchema>], correctOptionId: 'A' as const as OptionId } : q));
export type QuestionInput = z.infer<typeof questionSchema>;

/**
 * "Check answer": whether a separate AI solution agrees with a question's answer key.
 * differs / failed / checking / unchecked block publishing until the teacher corrects or confirms the answer.
 */
export const ANSWER_CHECK_STATUSES = ['not_needed', 'unchecked', 'checking', 'agrees', 'differs', 'failed', 'confirmed'] as const;
export type AnswerCheckStatus = (typeof ANSWER_CHECK_STATUSES)[number];
export interface AnswerCheckView {
  qid: string;
  status: AnswerCheckStatus;
  /** With `differs`: the option the check chose, or null when it found no single right option. */
  solvedOptionId?: string | null;
  /** The same for a numeric question: the number the check got, or null when it got none. */
  solvedValue?: string | null;
}
/** The answer the teacher saw when confirming; refused if the saved question has another one. */
export const confirmAnswerSchema = z.object({
  correctOptionId: z.enum(OPTION_IDS),
  /** Numeric questions: the answer with its unit, as shown to the teacher. */
  numericAnswer: z.string().max(80).optional(),
});

/** Uploads (requirements v1.0, Section 3): files up to 20 MB; longer textbooks are accepted, with up to 50 pages used per quiz. */
export const MAX_PDF_MB = 20;
export const MAX_QUIZ_PAGES = 50;
/** Photos of textbook pages per upload. */
export const MAX_PHOTOS = 10;

/** Text pasted by a teacher, stored and used like an uploaded file. */
export const pastedTextSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  subjectName: z.string().trim().max(80).optional(),
  text: z.string().trim().min(200, 'Paste at least 200 characters').max(200_000, 'Paste up to 200,000 characters'),
});

/** Pages to read from an uploaded file before generating a quiz from them. */
export const readPagesSchema = z.object({
  pages: z.array(z.number().int().min(1).max(5000)).min(1).max(MAX_QUIZ_PAGES, `Choose up to ${MAX_QUIZ_PAGES} pages`),
});

export const generationSourceSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('pdf'),
    materialId: objectIdSchema,
    pages: z.array(z.number().int().min(1).max(5000)).max(MAX_QUIZ_PAGES, `Choose up to ${MAX_QUIZ_PAGES} pages`).optional(),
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
  difficulty: quizDifficultySchema,
  /** True/false questions always have two options and numeric ones none to choose from; `optionCount` is then ignored. */
  questionType: z.enum(['mcq_single', 'true_false', 'numeric']).default('mcq_single'),
  optionCount: z.number().int().min(3).max(6).default(4),
  language: z.string().trim().min(2).max(40).default('English'),
  marksPerQuestion: z.number().min(0.25).max(100).default(1),
  instructions: z.string().trim().max(1000).optional(),
  /** Class the questions are written for. */
  classBand: z.enum(CLASS_BANDS).optional(),
});
export type GenerationRequest = z.infer<typeof generationRequestSchema>;

/* ------------------------------ Examination mode ------------------------------ */

/** Free: jump between questions. Sequential: forward only; earlier answers are frozen on the server. */
export const NAVIGATION_POLICIES = ['free', 'sequential'] as const;
/** What a disqualifying browser event does once the violation limit is reached. */
export const VIOLATION_POLICIES = ['WARNING_ONLY', 'TERMINATE_ATTEMPT'] as const;
/** Whether a reloaded / reopened examination page may continue the same attempt. */
export const RECOVERY_POLICIES = ['ALLOW_RESUME', 'TERMINATE_ON_REFRESH'] as const;
export const VIOLATION_TYPES = ['BACK_NAVIGATION', 'VISIBILITY_HIDDEN', 'FULLSCREEN_EXIT', 'TAB_SWITCH', 'REFRESH', 'NAVIGATION_AWAY'] as const;
export type NavigationPolicy = (typeof NAVIGATION_POLICIES)[number];
export type ViolationPolicy = (typeof VIOLATION_POLICIES)[number];
export type RecoveryPolicy = (typeof RECOVERY_POLICIES)[number];
export type ViolationType = (typeof VIOLATION_TYPES)[number];

/**
 * Feedback modes are stored as the two long-standing booleans so existing quizzes keep their
 * behaviour: INSTANT = immediateFeedback; END_OF_QUIZ = answers revealed after submission;
 * SCORE_ONLY = score and per-question correctness, never the key or explanations.
 */
export const FEEDBACK_MODES = ['INSTANT', 'END_OF_QUIZ', 'SCORE_ONLY'] as const;
export type FeedbackMode = (typeof FEEDBACK_MODES)[number];
export function feedbackModeOf(s: { immediateFeedback?: boolean | null; showCorrectAnswers?: boolean | null }): FeedbackMode {
  if (s.immediateFeedback) return 'INSTANT';
  return s.showCorrectAnswers === false ? 'SCORE_ONLY' : 'END_OF_QUIZ';
}
export function feedbackFlagsOf(mode: FeedbackMode, showCorrectAnswers = true) {
  if (mode === 'INSTANT') return { immediateFeedback: true, showCorrectAnswers };
  return { immediateFeedback: false, showCorrectAnswers: mode === 'END_OF_QUIZ' };
}

/** Examination settings, spread into the quiz settings. Defaults keep older quizzes unrestricted. */
export const examSettingsShape = {
  passingPercentage: z.number({ error: 'Enter a pass mark between 0 and 100' }).min(0, 'Pass mark cannot be below 0%').max(100, 'Pass mark can be at most 100%').nullable().default(40),
  navigationPolicy: z.enum(NAVIGATION_POLICIES).default('free'),
  requireFullscreen: z.boolean().default(false),
  violationPolicy: z.enum(VIOLATION_POLICIES).default('WARNING_ONLY'),
  /** With TERMINATE_ATTEMPT: the attempt ends when this many violations have been recorded. */
  violationLimit: z.number({ error: 'Enter how many violations end the attempt' }).int('Use a whole number').min(1, 'At least 1').max(20, 'At most 20').default(3),
  recoveryPolicy: z.enum(RECOVERY_POLICIES).default('ALLOW_RESUME'),
};

export const quizSettingsSchema = z
  .object({
    title: z.string({ error: 'Enter a quiz title' }).trim().min(2, 'Enter a quiz title (at least 2 characters)').max(160, 'Title must be 160 characters or fewer'),
    subjectId: objectIdSchema.optional(),
    subjectName: z.string({ error: SUBJECT_REQUIRED }).trim().min(1, SUBJECT_REQUIRED).max(80, 'Subject must be 80 characters or fewer'),
    language: z.string().trim().min(2, 'Enter a language, e.g. English').max(40, 'Language must be 40 characters or fewer').default('English'),
    difficulty: quizDifficultySchema.default('Medium'),
    marksPerQuestion: z.number({ error: 'Enter the marks per question' }).min(0.25, 'Marks per question must be at least 0.25').max(100, 'Marks per question can be at most 100').default(1),
    negativeMarking: z.number({ error: 'Enter negative marking (0 for none)' }).min(0, 'Negative marking cannot be below 0').max(100, 'Negative marking can be at most 100').default(0),
    durationMinutes: z.number({ error: 'Enter a time limit in minutes' }).int('Use whole minutes').min(1, 'Time limit must be at least 1 minute').max(600, 'Time limit can be at most 600 minutes').nullable().default(null),
    maxAttempts: z.number({ error: 'Enter the maximum attempts' }).int('Use a whole number of attempts').min(1, 'Allow at least 1 attempt').max(20, 'Allow at most 20 attempts').default(1),
    immediateFeedback: z.boolean().default(false),
    showCorrectAnswers: z.boolean().default(true),
    displayMode: z.enum(['one', 'list']).default('one'),
    /** Every attempt gets the questions in its own order. Off when not sent, so quizzes made before this setting keep their order. */
    shuffleQuestions: z.boolean().default(false),
    ...examSettingsShape,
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
  /** The chosen option's id or, for a numeric question, what the student typed. Checked against the question on the server. */
  selectedOptionId: z.string().trim().min(1).max(MAX_NUMERIC_ANSWER).nullable(),
  lock: z.boolean().optional().default(false),
  /**
   * Client save sequence (monotonic per attempt). A save is applied only if its sequence is newer
   * than the stored one, so a retried, delayed request can never overwrite a later answer.
   */
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /**
   * How sure the student was: Sure, Not sure or Guessed. Omitted by older clients (the stored
   * value is then left unchanged); null clears it, e.g. after the student picks another option.
   */
  confidence: confidenceSchema.nullable().optional(),
  /** Language the question was shown in when answered ("Read in Tamil"). */
  language: contentLanguageSchema.optional(),
  /** Time the student has spent on this question so far, measured on the device. Informational only. */
  timeMs: z.number().int().min(0).max(24 * 3600_000).optional(),
});

/** Answer to the "Check yourself" question that follows an explanation on the result page. */
export const checkAnswerSchema = z.object({
  questionId: z.string().min(1).max(64),
  selectedOptionId: z.enum(OPTION_IDS),
  language: contentLanguageSchema.default('en'),
});
export type CheckAnswerInput = z.infer<typeof checkAnswerSchema>;

/** Header carrying the per-page examination session key issued by start / resume. */
export const EXAM_SESSION_HEADER = 'x-exam-session';

/**
 * Start / resume body. `sessionKey` is a random value the examination page creates once per page
 * load and keeps in memory; a reload or another tab necessarily presents a different key.
 */
export const startAttemptSchema = z.object({
  acceptInstructions: z.boolean().optional(),
  sessionKey: z.string().min(16).max(128).regex(/^[\w-]+$/).optional(),
});
export const reviewMarkSchema = z.object({ questionId: z.string().min(1).max(64), marked: z.boolean() });
export const navigateSchema = z.object({ index: z.number().int().min(0).max(1000) });
export const violationSchema = z.object({
  type: z.enum(VIOLATION_TYPES),
  /** Informational only; the server records its own timestamp. */
  clientAt: z.coerce.date().optional(),
  detail: z.string().trim().max(200).optional(),
});
export type ViolationInput = z.infer<typeof violationSchema>;

/** Responses shared by the server and the client. */
export const examSessionResponseSchema = z.object({
  attemptId: z.string(),
  resumed: z.boolean(),
  /** Present while the attempt is open; absent when the attempt was closed (e.g. recovery disabled). */
  sessionKey: z.string().optional(),
  status: z.enum(['in_progress', 'submitted']),
  deadlineAt: z.coerce.date(),
  serverNow: z.coerce.date(),
  remainingMs: z.number(),
  terminated: z.boolean().optional(),
  reason: z.string().optional(),
});
export type ExamSessionResponse = z.infer<typeof examSessionResponseSchema>;

export const violationResponseSchema = z.object({
  recorded: z.boolean(),
  violationCount: z.number(),
  violationLimit: z.number(),
  policy: z.enum(VIOLATION_POLICIES),
  terminated: z.boolean(),
  message: z.string(),
});
export type ViolationResponse = z.infer<typeof violationResponseSchema>;

export const SUBMISSION_REASONS = ['manual', 'timeout', 'violation', 'recovery_disabled'] as const;
export type SubmissionReason = (typeof SUBMISSION_REASONS)[number];

export const ASSIGNMENT_STATUSES = ['scheduled', 'published', 'in_progress', 'completed', 'closed'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number] | 'draft';
