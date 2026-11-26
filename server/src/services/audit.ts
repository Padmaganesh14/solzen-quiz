import type { Request } from 'express';
import type { Types } from 'mongoose';
import { AuditLog } from '../models/AuditLog';
import { logger } from '../lib/logger';

interface AuditEntry {
  action: string;
  targetType?: string;
  targetId?: string | Types.ObjectId;
  summary?: string;
  metadata?: Record<string, unknown>;
  institutionId?: Types.ObjectId | null;
}

/** Records an audit event. Never throws: an audit failure must not undo the action itself. */
export async function audit(req: Request, entry: AuditEntry) {
  try {
    await AuditLog.create({
      institutionId: entry.institutionId ?? req.ctx?.institutionId ?? null,
      actorId: req.ctx?.userId ?? null,
      actorRole: req.ctx?.role,
      actorName: req.ctx?.fullName,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId?.toString(),
      summary: entry.summary,
      metadata: entry.metadata,
      ip: req.ip,
      requestId: req.requestId,
    });
  } catch (err) {
    logger.warn({ err, action: entry.action }, 'Failed to write audit log');
  }
}
