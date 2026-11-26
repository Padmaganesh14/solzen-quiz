import { Schema, model, type InferSchemaType } from 'mongoose';
import { DEFAULT_TIMEZONE } from '@portal/shared';

const institutionSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, required: true, unique: true, lowercase: true, trim: true },
    contactEmail: { type: String, lowercase: true, trim: true },
    phone: String,
    address: String,
    status: { type: String, enum: ['active', 'suspended'], default: 'active', index: true },
    dailyGenerationQuota: { type: Number, default: 50 },
    /** IANA time zone used for calendar days (streaks, Problem of the Day, daily XP cap). */
    timezone: { type: String, default: DEFAULT_TIMEZONE },
    settings: {
      /** When false, nothing is awarded and the UI hides gamification. */
      gamificationEnabled: { type: Boolean, default: true },
    },
  },
  { timestamps: true },
);

export type InstitutionDoc = InferSchemaType<typeof institutionSchema>;
export const Institution = model('Institution', institutionSchema);
