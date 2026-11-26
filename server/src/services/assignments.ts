import type { AssignmentStatus } from '@portal/shared';

/** Derives the lifecycle status shown to teachers from the schedule and completion. */
export function assignmentStatus(a: { startAt: Date; dueAt: Date; closedAt?: Date | null }, completed: number, assigned: number, started: number): AssignmentStatus {
  const now = new Date();
  if (a.startAt > now) return 'scheduled';
  if (assigned > 0 && completed >= assigned) return 'completed';
  if (a.closedAt || a.dueAt <= now) return 'closed';
  return started > 0 ? 'in_progress' : 'published';
}
