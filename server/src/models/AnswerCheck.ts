import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/*
 * The AI's own solution to a question (requirements v1.0, Section 3), solved without seeing the key.
 * Keyed by stem and options only, so correcting an answer key compares against the stored solution
 * instead of calling the AI again. Holds no question text beyond the normalised answer.
 */
const answerCheckSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    status: { type: String, enum: ['checking', 'solved', 'failed'], required: true },
    /** Normalised text of the option the solver chose; null when it found no single right option. */
    answer: { type: String, default: null },
    model: String,
    lockOwner: String,
    lockExpiresAt: Date,
  },
  { timestamps: true },
);
export type AnswerCheckDoc = InferSchemaType<typeof answerCheckSchema> & { _id: Types.ObjectId };
export const AnswerCheck = model('AnswerCheck', answerCheckSchema);
