import { Router } from 'express';
import { ah, ok } from '../../lib/http';
import { authenticate, ctxOf } from '../../middleware/auth';
import { idParam } from '../../middleware/common';
import { Notification } from '../../models/Notification';

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

notificationsRouter.get(
  '/',
  ah(async (req, res) => {
    const { userId } = ctxOf(req);
    const [items, unread] = await Promise.all([
      Notification.find({ userId }).sort({ createdAt: -1 }).limit(20).lean(),
      Notification.countDocuments({ userId, readAt: null }),
    ]);
    ok(res, {
      unread,
      items: items.map((n) => ({ id: n._id.toString(), type: n.type, title: n.title, body: n.body, link: n.link, readAt: n.readAt, createdAt: n.createdAt })),
    });
  }),
);

notificationsRouter.post(
  '/read-all',
  ah(async (req, res) => {
    await Notification.updateMany({ userId: ctxOf(req).userId, readAt: null }, { readAt: new Date() });
    ok(res, { success: true });
  }),
);

notificationsRouter.post(
  '/:id/read',
  ah(async (req, res) => {
    await Notification.updateOne({ _id: idParam(req), userId: ctxOf(req).userId }, { readAt: new Date() });
    ok(res, { success: true });
  }),
);
