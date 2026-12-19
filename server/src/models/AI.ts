import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { BLOOM_LEVELS, CLASS_BANDS, DIFFICULTIES, OPTION_IDS } from '@portal/shared';
import { numericField } from './numericField';

// `misconceptionTag` labels what a wrong option represents. Students see only the one behind their own wrong answer, as interim feedback after submitting.
const optionSchema = new Schema({ id: { type: String, enum: OPTION_IDS, required: true }, text: { type: String, required: true }, misconceptionTag: { type: String, maxlength: 80 } }, { _id: false });

/**
 * Reusable question bank. Deduplicated by a normalized hash, enforced by a unique index
 * per scope: `global` questions come from non-sensitive topic prompts; `institution`
 * questions come from private material and are never visible to other institutions.
 */
const questionSchema = new Schema(
  {
    scope: { type: String, enum: ['global', 'institution'], required: true },
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', default: null },
    questionHash: { type: String, required: true },
    question: { type: String, required: true },
    options: { type: [optionSchema], required: true },
    correctOptionId: { type: String, enum: OPTION_IDS, required: true },
    explanation: { type: String, required: true },
    topic: { type: String, required: true },
    difficulty: { type: String, enum: DIFFICULTIES, required: true },
    conceptTag: { type: String, maxlength: 80 },
    bloomLevel: { type: String, enum: BLOOM_LEVELS },
    classBand: { type: String, enum: CLASS_BANDS },
    sourcePage: Number,
    numeric: numericField,
    subject: String,
    language: String,
    flagged: { type: Boolean, default: false },
    flaggedReason: String,
    /** Set once a teacher has published the question unchanged: normalised subject, language, difficulty and topic, for finding it again. */
    approvedKey: String,
    approvedAt: Date,
  },
  { timestamps: true },
);
questionSchema.index({ scope: 1, institutionId: 1, questionHash: 1 }, { unique: true });
questionSchema.index({ approvedKey: 1, approvedAt: 1 }, { partialFilterExpression: { approvedKey: { $type: 'string' } } });
export type QuestionDoc = InferSchemaType<typeof questionSchema> & { _id: Types.ObjectId };
export const Question = model('Question', questionSchema);

/** Maps a deterministic generation key to a validated question set; doubles as the generation lock. */
const generationCacheSchema = new Schema(
  {
    scope: { type: String, enum: ['global', 'institution'], required: true },
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', default: null },
    cacheKey: { type: String, required: true },
    status: { type: String, enum: ['generating', 'ready', 'failed', 'invalidated'], required: true },
    lockOwner: String,
    lockExpiresAt: Date,
    questionIds: [{ type: Schema.Types.ObjectId, ref: 'Question' }],
    model: String,
    promptVersion: String,
    cacheVersion: Number,
    requestSummary: String,
    subject: String,
    hitCount: { type: Number, default: 0 },
    lastHitAt: Date,
    expiresAt: { type: Date, default: null },
    error: String,
    attempts: { type: Number, default: 0 },
    reviewStatus: { type: String, enum: ['unreviewed', 'approved', 'rejected'], default: 'unreviewed' },
    invalidatedReason: String,
  },
  { timestamps: true },
);
generationCacheSchema.index({ scope: 1, institutionId: 1, cacheKey: 1 }, { unique: true });
generationCacheSchema.index({ status: 1, updatedAt: -1 });
export const QuizGenerationCache = model('QuizGenerationCache', generationCacheSchema);

/** A teacher's generation request. Polled by the client until it succeeds or fails. */
const generationJobSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    idempotencyKey: { type: String },
    cacheId: { type: Schema.Types.ObjectId, ref: 'QuizGenerationCache' },
    status: { type: String, enum: ['queued', 'running', 'succeeded', 'failed'], default: 'queued' },
    cacheHit: { type: Boolean, default: false },
    /** Approved questions taken from the bank; they come first in `questionIds`. */
    bankCount: { type: Number, default: 0 },
    request: Schema.Types.Mixed,
    questionIds: [{ type: Schema.Types.ObjectId, ref: 'Question' }],
    warnings: [String],
    error: String,
    correlationId: String,
    finishedAt: Date,
  },
  { timestamps: true },
);
generationJobSchema.index(
  { teacherId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);
generationJobSchema.index({ institutionId: 1, createdAt: -1 });
export const GenerationJob = model('GenerationJob', generationJobSchema);

/** One row per generation request (hit or miss). Contains no prompt text or student data. */
const aiUsageLogSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    feature: { type: String, default: 'quiz_generation' },
    model: String,
    cacheHit: { type: Boolean, required: true },
    status: { type: String, enum: ['success', 'failed'], required: true },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    estimatedCostUsd: { type: Number, default: 0 },
    durationMs: Number,
    questionCount: Number,
    errorCode: String,
    correlationId: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
aiUsageLogSchema.index({ createdAt: -1 });
aiUsageLogSchema.index({ institutionId: 1, createdAt: -1 });
export const AIUsageLog = model('AIUsageLog', aiUsageLogSchema);

const learningMaterialSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true },
    subjectName: String,
    originalName: String,
    storageKey: { type: String, required: true },
    /** How the file is read. Photos are stored as a PDF. */
    kind: { type: String, enum: ['pdf', 'docx', 'text'], default: 'pdf' },
    /** SHA-256 of the file; finds text already extracted from the same file. Missing on older uploads until they are processed again. */
    fileHash: String,
    /** Pages the teacher last asked to read. Empty: the whole file (only for files within the per-quiz page limit). */
    requestedPages: { type: [Number], default: [] },
    sizeBytes: Number,
    pageCount: { type: Number, default: 0 },
    /** Extracted text per page (kept separate from the binary, which lives in object storage). */
    pages: { type: [{ n: Number, text: String, _id: false }], default: [], select: false },
    textChars: { type: Number, default: 0 },
    /**
     * uploaded → processing → ready (completed) | failed. `needs_ocr` is used only when the PDF has no
     * text layer and OCR is disabled on this server; the teacher can still start OCR later.
     */
    status: { type: String, enum: ['uploaded', 'processing', 'ready', 'needs_ocr', 'failed'], default: 'uploaded' },
    /** What the background job is doing while `processing`. */
    stage: { type: String, enum: ['extracting', 'ocr', null], default: null },
    progress: { done: { type: Number, default: 0 }, total: { type: Number, default: 0 } },
    extractionMethod: { type: String, enum: ['text', 'ocr', 'mixed', null], default: null },
    /** Mean Tesseract confidence (0-100) across OCR'd pages. */
    ocrConfidence: Number,
    processedAt: Date,
    error: String,
  },
  { timestamps: true },
);
learningMaterialSchema.index({ institutionId: 1, teacherId: 1, createdAt: -1 });
export const LearningMaterial = model('LearningMaterial', learningMaterialSchema);
