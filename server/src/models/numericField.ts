import { Schema } from 'mongoose';

/** Set on numeric questions only. Their one option holds the answer as text ("20 cm") and is never sent to students before they may see it. */
export const numericField = {
  type: new Schema({ answer: { type: String, required: true }, tolerance: String, unit: String, unitRequired: Boolean }, { _id: false }),
  default: undefined,
};
