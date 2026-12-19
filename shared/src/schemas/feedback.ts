import { z } from 'zod';

/*
 * Personalised feedback (requirements v1.0, Section 5).
 * Students say how sure they were; the server combines that with right/wrong to pick one of four
 * feedback cases. All feedback text is generated once per question (per class band and language)
 * when a quiz is assigned, stored on the server, and only read when a student submits.
 */

/** "Sure", "Not sure", "Guessed". */
export const CONFIDENCE_LEVELS = ['sure', 'not_sure', 'guessed'] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];
export const confidenceSchema = z.enum(CONFIDENCE_LEVELS);

/** Languages for questions and feedback in v1.0. */
export const CONTENT_LANGUAGES = ['en', 'ta'] as const;
export type ContentLanguage = (typeof CONTENT_LANGUAGES)[number];
export const contentLanguageSchema = z.enum(CONTENT_LANGUAGES);

/** Explanation bands by class (Section 5, "Explanations by class band"). */
export const CLASS_BANDS = ['6-8', '9-10', '11-12'] as const;
export type ClassBand = (typeof CLASS_BANDS)[number];
/** Used when a class's grade cannot be read from its grade level or name. */
export const DEFAULT_CLASS_BAND: ClassBand = '9-10';

/** Tip types for right answers (Section 5). A student never gets the same type twice in a row. */
export const TIP_TYPES = ['faster_method', 'trap_to_avoid', 'self_check', 'next_chapter', 'real_life', 'exam_pattern'] as const;
export type TipType = (typeof TIP_TYPES)[number];

/**
 * The three tips written for each question, by band (Section 5, "Tips favoured"). Fixed per band so
 * that the English and Tamil content of a question always offer the same types: the rotation then
 * holds whichever language the student reads.
 */
export const BAND_TIP_TYPES: Record<ClassBand, readonly TipType[]> = {
  '6-8': ['self_check', 'real_life', 'trap_to_avoid'],
  '9-10': ['faster_method', 'trap_to_avoid', 'exam_pattern'],
  '11-12': ['next_chapter', 'exam_pattern', 'faster_method'],
};

export const FEEDBACK_CASES = ['right_sure', 'right_unsure', 'wrong_sure', 'wrong_unsure'] as const;
export type FeedbackCase = (typeof FEEDBACK_CASES)[number];

/**
 * The four feedback cases. A right or wrong answer without a confidence choice is treated as
 * "not sure": the student gets the fuller explanation, which is the safer default.
 */
export function feedbackCaseOf(isCorrect: boolean | null | undefined, confidence: Confidence | null | undefined): FeedbackCase | null {
  if (isCorrect === null || isCorrect === undefined) return null;
  const sure = confidence === 'sure';
  if (isCorrect) return sure ? 'right_sure' : 'right_unsure';
  return sure ? 'wrong_sure' : 'wrong_unsure';
}

/**
 * Reads the class number (6-12) from a grade level or class name such as "9", "Grade 9 – A",
 * "Class 11", "STD 7", "XI" or "GRADE 12", and returns its band. Returns null when no class
 * number between 6 and 12 can be found.
 */
export function classBandOf(text: string | null | undefined): ClassBand | null {
  if (!text) return null;
  // Class times ("6 PM") are not class numbers.
  const t = text.normalize('NFKC').toLowerCase().replace(/\b\d{1,2}([:.]\d{2})?\s*(am|pm)\b/g, ' ');
  const roman: Record<string, number> = { vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };
  // "Class 11" wins over any other number in the name ("Batch 7 - Class 11").
  const found =
    t.match(/\b(?:class|grade|std|standard)\W*(1[0-2](?![0-9])|[6-9](?![0-9])|(?:xii|xi|x|ix|viii|vii|vi)\b)/) ??
    t.match(/(?:^|[^0-9])(1[0-2]|[6-9])(?:st|nd|rd|th)?(?![0-9])/) ??
    t.match(/\b(xii|xi|x|ix|viii|vii|vi)\b/);
  const n = found ? (roman[found[1]] ?? Number(found[1])) : NaN;
  if (n >= 6 && n <= 8) return '6-8';
  if (n === 9 || n === 10) return '9-10';
  if (n === 11 || n === 12) return '11-12';
  return null;
}

/**
 * Length rules per band (Section 5): total words of one explanation and the longest sentence.
 * Starting values from the requirements; Phase 6 moves them into super-admin settings.
 */
export const BAND_RULES: Record<ClassBand, { minWords: number; maxWords: number; maxSentenceWords: number }> = {
  '6-8': { minWords: 50, maxWords: 90, maxSentenceWords: 12 },
  '9-10': { minWords: 80, maxWords: 150, maxSentenceWords: 18 },
  '11-12': { minWords: 120, maxWords: 220, maxSentenceWords: 25 },
};

/** Words an explanation must never use (Section 5: no words such as "easy" or "obviously"). */
export const BANNED_WORDS = ['easy', 'easily', 'obviously', 'obvious', 'simply', 'clearly', 'trivial', 'trivially', 'just'] as const;

/* ---------------------------------- Requests ---------------------------------- */

/** Translated question text for "Read in Tamil". Never contains the answer key. */
export const translationQuerySchema = z.object({ lang: contentLanguageSchema.default('ta') });
export const resultQuerySchema = z.object({ lang: contentLanguageSchema.default('en') });

export const reportFeedbackSchema = z.object({ questionId: z.string().min(1).max(60), language: contentLanguageSchema.default('en') });

const part = z.string().trim().min(1, 'Fill in every part').max(2000);
const checkOptionId = z.enum(['A', 'B', 'C', 'D']);
/** A teacher's version of an explanation. Used only in their school. */
export const feedbackEditSchema = z.object({
  tips: z.array(z.object({ type: z.enum(TIP_TYPES), text: part })).length(3),
  whyRight: z.array(part).min(1).max(3),
  wrongOptions: z.array(z.object({ optionText: z.string().min(1).max(1000), thinking: part, idea: part, workedStep: part })).min(1).max(5),
  basics: z.object({ idea: part, workedStep: part, buildingBlock: part }),
  check: z
    .object({ question: part, options: z.array(z.object({ id: checkOptionId, text: part })).length(4), correctOptionId: checkOptionId, explanation: part })
    .refine((c) => new Set(c.options.map((o) => o.id)).size === 4, 'The check question needs options A to D'),
  revise: part,
});
export type FeedbackEditInput = z.infer<typeof feedbackEditSchema>;

/**
 * ready / edited are shown to students; preparing is still being written. The teacher is needed for
 * needs_review (failed the class-band checks twice), disputed (the AI solved the question
 * differently from the key) and hidden (reported by 3 students).
 */
export type FeedbackReviewState = 'ready' | 'edited' | 'preparing' | 'needs_review' | 'disputed' | 'hidden';
export interface FeedbackReviewItem {
  key: string;
  number: number;
  question: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
  band: ClassBand;
  language: ContentLanguage;
  state: FeedbackReviewState;
  issues: string[];
  reports: number;
  /** The school has its own version. */
  edited: boolean;
  /** What students see, or the held-back draft to correct. Null while nothing has been written. */
  content: FeedbackEditInput | null;
}
