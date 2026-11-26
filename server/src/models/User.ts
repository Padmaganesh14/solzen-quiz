import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { ROLES } from '@portal/shared';

const userSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', default: null },
    role: { type: String, enum: ROLES, required: true },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    // Usernames are globally unique so login needs only username + password.
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    email: { type: String, lowercase: true, trim: true },
    passwordHash: { type: String, select: false },
    googleSub: { type: String },
    status: { type: String, enum: ['active', 'suspended', 'invited'], default: 'active' },
    mustChangePassword: { type: Boolean, default: false },
    subjectIds: [{ type: Schema.Types.ObjectId, ref: 'Subject' }],
    failedLoginCount: { type: Number, default: 0, select: false },
    lockedUntil: { type: Date, default: null, select: false },
    lastLoginAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

userSchema.index({ institutionId: 1, role: 1, status: 1 });
userSchema.index({ institutionId: 1, fullName: 1 });
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
userSchema.index({ googleSub: 1 }, { unique: true, partialFilterExpression: { googleSub: { $type: 'string' } } });

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
export const User = model('User', userSchema);
