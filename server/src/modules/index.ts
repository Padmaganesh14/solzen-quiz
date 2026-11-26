import type { Router } from 'express';
import { adminRouter } from './admin/admin.routes';
import { notificationsRouter } from './common/notifications.routes';
import { institutionRouter } from './institution/institution.routes';
import { studentRouter } from './student/student.routes';
import { aiRouter, teacherRouter } from './teacher/teacher.routes';

/** Role-specific API routers, mounted under /api. Each applies its own role guard. */
export const featureRouters: Array<[string, Router]> = [
  ['/notifications', notificationsRouter],
  ['/admin', adminRouter],
  ['/institution', institutionRouter],
  ['/teacher', teacherRouter],
  ['/ai', aiRouter],
  ['/student', studentRouter],
];
