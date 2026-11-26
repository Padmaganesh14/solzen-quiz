import type { Types } from 'mongoose';
import { Notification } from '../models/Notification';
import { logger } from '../lib/logger';

/** Creates in-app notifications for many users. Failures are logged, never thrown. */
export async function notify(
  userIds: Types.ObjectId[],
  n: { institutionId?: Types.ObjectId | null; type: string; title: string; body?: string; link?: string },
) {
  if (!userIds.length) return;
  try {
    await Notification.insertMany(userIds.map((userId) => ({ userId, ...n })), { ordered: false });
  } catch (err) {
    logger.warn({ err, type: n.type }, 'Failed to create notifications');
  }
}
