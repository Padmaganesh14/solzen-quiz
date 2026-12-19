import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/*
 * One school's view of a stored explanation: its teachers' corrected version and its students'
 * reports. The shared AI explanation (FeedbackContent) is never changed by a school, so nothing
 * here can affect another school.
 */
const schoolFeedbackSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    /** `FeedbackContent.cacheKey` of the explanation. */
    cacheKey: { type: String, required: true },
    /** The school's own version; null while it still uses the shared one. */
    content: { type: Schema.Types.Mixed, default: null },
    editedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    editedAt: { type: Date, default: null },
    /** Students who reported the version shown now. Cleared when a teacher corrects or keeps it. */
    reporterIds: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
  },
  { timestamps: true },
);
schoolFeedbackSchema.index({ institutionId: 1, cacheKey: 1 }, { unique: true });
export type SchoolFeedbackDoc = InferSchemaType<typeof schoolFeedbackSchema> & { _id: Types.ObjectId };
export const SchoolFeedback = model('SchoolFeedback', schoolFeedbackSchema);
