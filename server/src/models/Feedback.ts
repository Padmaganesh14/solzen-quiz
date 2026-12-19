import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { CLASS_BANDS, CONTENT_LANGUAGES } from '@portal/shared';

/*
 * Feedback content (requirements v1.0, Section 8: "AI: call once, store forever").
 * One document per cache key = SHA-256(question fingerprint + class band + language + variant +
 * prompt version). Built once in the background when a quiz is assigned; a student's submit only
 * reads it and never calls the AI. Shared by every school: it contains only question-derived text.
 *
 * Statuses:
 *  - generating   one owner holds the lock (lockExpiresAt) and is calling the AI
 *  - ready        validated; served to students
 *  - needs_review failed the class-band checks twice (generated, regenerated once); not served
 *                 until a teacher reviews it (teacher review UI: later phase)
 *  - disputed     the AI's own solution disagrees with the answer key; not served
 *  - failed       the AI call failed after retries; retried later by the sweeper
 * Students get interim feedback (the wrong idea behind their option) until content is `ready`.
 */
export const FEEDBACK_STATUSES = ['generating', 'ready', 'needs_review', 'disputed', 'failed'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

const optionSnapshot = new Schema({ id: String, text: String, wrongIdea: String }, { _id: false });

const feedbackContentSchema = new Schema(
  {
    cacheKey: { type: String, required: true, unique: true },
    fingerprint: { type: String, required: true },
    band: { type: String, enum: CLASS_BANDS, required: true },
    language: { type: String, enum: CONTENT_LANGUAGES, required: true },
    variant: { type: String, required: true },
    promptVersion: { type: String, required: true },
    /** `teacher` content was written or corrected by a teacher and is never overwritten by the AI. */
    source: { type: String, enum: ['ai', 'teacher'], default: 'ai' },
    status: { type: String, enum: FEEDBACK_STATUSES, required: true },
    /** The question this content was written for, kept so the sweeper can regenerate it on its own. */
    question: {
      subject: String,
      topic: String,
      text: String,
      options: { type: [optionSnapshot], default: [] },
      correctOptionId: String,
    },
    /** Validated feedback payload (see services/feedback/content.ts for the shape). */
    content: { type: Schema.Types.Mixed, default: null },
    /** The last raw AI output that failed the checks, kept for teacher review. Never served to students. */
    draft: { type: Schema.Types.Mixed, default: null },
    /** Why the last generation was not accepted (validation issues, disputed answer, provider error). */
    issues: { type: [String], default: [] },
    model: String,
    lockOwner: String,
    lockExpiresAt: Date,
    /** AI calls made for this key (including regenerations and retries). */
    calls: { type: Number, default: 0 },
    /** Failed build rounds; drives the sweeper's back-off. */
    failures: { type: Number, default: 0 },
    nextRetryAt: { type: Date, default: null },
    /** School and teacher whose assignment first requested this content (for cost per school). */
    firstInstitutionId: { type: Schema.Types.ObjectId, ref: 'Institution', default: null },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    readyAt: { type: Date, default: null },
  },
  { timestamps: true },
);
feedbackContentSchema.index({ fingerprint: 1, band: 1, language: 1 });
feedbackContentSchema.index({ status: 1, nextRetryAt: 1 });

export type FeedbackContentDoc = InferSchemaType<typeof feedbackContentSchema> & { _id: Types.ObjectId };
export const FeedbackContent = model('FeedbackContent', feedbackContentSchema);
