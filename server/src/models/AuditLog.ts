import { Schema, model } from 'mongoose';

const auditLogSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', default: null },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorRole: String,
    actorName: String,
    action: { type: String, required: true },
    targetType: String,
    targetId: String,
    summary: String,
    metadata: Schema.Types.Mixed,
    ip: String,
    requestId: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
auditLogSchema.index({ institutionId: 1, createdAt: -1 });
auditLogSchema.index({ actorId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });

export const AuditLog = model('AuditLog', auditLogSchema);
