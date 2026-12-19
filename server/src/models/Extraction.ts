import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/*
 * Text extracted from uploaded files (requirements v1.0, Sections 3 and 8): one row per page, keyed by
 * the SHA-256 of the file, so the same file is never read twice, whoever uploads it. A row can only be
 * reached through a teacher's own LearningMaterial, which proves that they hold the same file.
 */
const extractedPageSchema = new Schema(
  {
    fileHash: { type: String, required: true },
    page: { type: Number, required: true },
    text: { type: String, default: '' },
    method: { type: String, enum: ['text', 'ocr'], required: true },
    /** Tesseract confidence (0-100) for pages read with OCR. */
    confidence: Number,
  },
  { timestamps: true },
);
extractedPageSchema.index({ fileHash: 1, page: 1 }, { unique: true });
export type ExtractedPageDoc = InferSchemaType<typeof extractedPageSchema> & { _id: Types.ObjectId };
export const ExtractedPage = model('ExtractedPage', extractedPageSchema);
