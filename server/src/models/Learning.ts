import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { DIFFICULTIES, OPTION_IDS } from '@portal/shared';

/*
 * Phase B: academic mastery and adaptive learning.
 * ConceptMastery is the only academic score used by teacher, parent and institution reports.
 * It is recomputed from graded assignment attempts only. Practice, revision, reviews and
 * flashcards (below) never write it, and XP never reads or writes it.
 */

const day = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ };
const optionSchema = new Schema({ id: { type: String, enum: OPTION_IDS, required: true }, text: { type: String, required: true } }, { _id: false });

/** Question snapshot used by practice, reviews and flashcards (copied from an immutable QuizVersion or the bank). */
const snapshotFields = {
  questionHash: { type: String, required: true },
  quizVersionId: { type: Schema.Types.ObjectId, ref: 'QuizVersion', default: null },
  qid: { type: String, default: null },
  bankQuestionId: { type: Schema.Types.ObjectId, ref: 'Question', default: null },
  subjectName: String,
  question: { type: String, required: true },
  options: { type: [optionSchema], required: true },
  correctOptionId: { type: String, enum: OPTION_IDS, required: true },
  explanation: { type: String, required: true },
  topic: { type: String, required: true },
  difficulty: { type: String, enum: DIFFICULTIES, default: 'Medium' },
};

const conceptMasterySchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    subjectName: { type: String, required: true },
    /** Normalised subject/topic names: the identity used for grouping. */
    subjectKey: { type: String, required: true },
    topic: { type: String, required: true },
    topicKey: { type: String, required: true },
    /** 0–1 exponentially weighted accuracy (see config/learning.ts). */
    mastery: { type: Number, required: true },
    /** 0–1, from the number of answered questions. */
    confidence: { type: Number, required: true },
    answered: { type: Number, required: true },
    correct: { type: Number, required: true },
    lastPractisedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
conceptMasterySchema.index({ studentId: 1, subjectKey: 1, topicKey: 1 }, { unique: true });
conceptMasterySchema.index({ institutionId: 1, subjectKey: 1, topicKey: 1 });
export type ConceptMasteryDoc = InferSchemaType<typeof conceptMasterySchema> & { _id: Types.ObjectId };
export const ConceptMastery = model('ConceptMastery', conceptMasterySchema);

/** SM-2 spaced-repetition schedule per student and question (by question hash). */
const reviewItemSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    ...snapshotFields,
    easiness: { type: Number, default: 2.5 },
    repetitions: { type: Number, default: 0 },
    intervalDays: { type: Number, default: 0 },
    /** Day (institution time zone) the item is next due. */
    dueDay: { ...day, required: true },
    lapses: { type: Number, default: 0 },
    lastReviewedAt: { type: Date, default: null },
    /** Where the item came from first. */
    origin: { type: String, enum: ['attempt', 'practice', 'flashcard'], required: true },
    /** Identifies the last miss applied (attempt/practice/flashcard), so re-running it is a no-op. */
    lastEventKey: { type: String, default: null },
    /** Optimistic-concurrency counter: a review only applies against the version it read. */
    rev: { type: Number, default: 0 },
  },
  { timestamps: true },
);
reviewItemSchema.index({ studentId: 1, questionHash: 1 }, { unique: true });
reviewItemSchema.index({ institutionId: 1, studentId: 1, dueDay: 1 });
export type ReviewItemDoc = InferSchemaType<typeof reviewItemSchema> & { _id: Types.ObjectId };
export const ReviewItem = model('ReviewItem', reviewItemSchema);

const practiceItemSchema = new Schema(
  {
    ...snapshotFields,
    selectedOptionId: { type: String, enum: [...OPTION_IDS, null], default: null },
    isCorrect: { type: Boolean, default: null },
    answeredAt: { type: Date, default: null },
  },
  { _id: false },
);

/**
 * Self-directed practice outside assignments: adaptive weak-topic practice or revision from
 * mistakes. Earns XP (effort) but never changes assignment results or academic mastery.
 */
const practiceSessionSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['adaptive', 'revision'], required: true },
    title: { type: String, required: true },
    subjectName: String,
    status: { type: String, enum: ['in_progress', 'completed'], default: 'in_progress' },
    targetCount: { type: Number, required: true },
    currentDifficulty: { type: String, enum: DIFFICULTIES, default: 'Medium' },
    items: { type: [practiceItemSchema], default: [] },
    correctCount: { type: Number, default: 0 },
    warnings: { type: [String], default: [] },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
practiceSessionSchema.index({ institutionId: 1, studentId: 1, createdAt: -1 });
// One open adaptive and one open revision session per student.
practiceSessionSchema.index({ studentId: 1, kind: 1 }, { unique: true, partialFilterExpression: { status: 'in_progress' }, name: 'one_open_practice' });
export type PracticeSessionDoc = InferSchemaType<typeof practiceSessionSchema> & { _id: Types.ObjectId };
export const PracticeSession = model('PracticeSession', practiceSessionSchema);

/** "What to work on next", cached per target per day. Built from aggregated mastery numbers only. */
const recommendationSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    scope: { type: String, enum: ['student', 'class'], required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    day: { ...day, required: true },
    text: { type: String, required: true },
    source: { type: String, enum: ['ai', 'fallback'], required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
recommendationSchema.index({ scope: 1, targetId: 1, day: 1 }, { unique: true });
recommendationSchema.index({ institutionId: 1, createdAt: -1 });
export const Recommendation = model('Recommendation', recommendationSchema);
