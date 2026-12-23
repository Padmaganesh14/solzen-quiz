/**
 * Pure calculations behind the teacher dashboard. Every figure is derived from records the
 * API returned; nothing is estimated or filled in. `null` always means "no data" and is kept
 * distinct from a real 0.
 */

/** A row of GET /teacher/analytics `assignments`. `average` is the mean best score (%) of students who submitted. */
export interface AnalyticsAssignment {
  id: string;
  title: string;
  className: string;
  startAt: string;
  dueAt: string;
  assigned: number;
  completed: number;
  average: number | null;
}

/** A row of GET /teacher/assignments. */
export interface AssignmentRow {
  id: string;
  quizId: string;
  title: string;
  subjectName?: string;
  className?: string;
  startAt: string;
  dueAt: string;
  assigned: number;
  completed: number;
  average: number | null;
  status: 'scheduled' | 'published' | 'in_progress' | 'completed' | 'closed';
}

export type Period = '30d' | '90d' | 'all';
export const PERIODS: Array<{ value: Period; label: string }> = [
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All time' },
];

export interface Filters {
  period: Period;
  /** Class name, or '' for every class. */
  className: string;
}

const DAY = 86_400_000;

/** True when the assessment's due date falls inside the period (looking back from `now`). */
export function inPeriod(dueAt: string, period: Period, now = Date.now()) {
  if (period === 'all') return true;
  const days = period === '30d' ? 30 : 90;
  return new Date(dueAt).getTime() >= now - days * DAY;
}

function matches<T extends { dueAt: string; className?: string }>(row: T, f: Filters, now: number) {
  return inPeriod(row.dueAt, f.period, now) && (!f.className || row.className === f.className);
}

export interface TrendPoint {
  id: string;
  title: string;
  className: string;
  dueAt: string;
  /** Mean best score of students who submitted, %. */
  average: number;
  /** Students who submitted ÷ students assigned, %. */
  completion: number;
  completed: number;
  assigned: number;
}

/** One point per assessment that has at least one submission, oldest first. Assessments without results are counted, not plotted. */
export function trendPoints(rows: AnalyticsAssignment[], f: Filters, now = Date.now()) {
  const inScope = rows.filter((r) => new Date(r.startAt).getTime() <= now && matches(r, f, now));
  const points: TrendPoint[] = inScope
    .filter((r) => r.average !== null && r.completed > 0)
    .map((r) => ({
      id: r.id,
      title: r.title,
      className: r.className,
      dueAt: r.dueAt,
      average: r.average as number,
      completion: r.assigned ? (r.completed / r.assigned) * 100 : 0,
      completed: r.completed,
      assigned: r.assigned,
    }))
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  return { points, withoutResults: inScope.length - points.length };
}

export interface CompletionSummary {
  submitted: number;
  /** Not yet submitted, assessment still open. */
  pending: number;
  /** Not submitted and the assessment is closed or past due. */
  missed: number;
  total: number;
  /** submitted ÷ total, %; null when nothing has been assigned. */
  rate: number | null;
}

/**
 * Student-assessment pairs for assessments that have opened. Matches the server's completion
 * rate (aggregateSummaries): completed ÷ assigned over assignments with startAt ≤ now.
 */
export function completionSummary(rows: AssignmentRow[], f: Filters, now = Date.now()): CompletionSummary {
  let submitted = 0;
  let pending = 0;
  let missed = 0;
  for (const r of rows) {
    if (r.status === 'scheduled' || !matches(r, f, now)) continue;
    const outstanding = Math.max(0, r.assigned - r.completed);
    submitted += Math.min(r.completed, r.assigned);
    if (r.status === 'closed') missed += outstanding;
    else pending += outstanding;
  }
  const total = submitted + pending + missed;
  return { submitted, pending, missed, total, rate: total ? (submitted / total) * 100 : null };
}

export interface ClassBar {
  className: string;
  /** Mean of every student's best score across the class's assessments, %; null when no one has submitted. */
  average: number | null;
  /** Number of scored submissions behind the average. */
  submissions: number;
  students?: number;
}

/**
 * Average per class, weighted by submissions: Σ(average × completed) ÷ Σ completed, which equals
 * the server's per-class mean of best scores. Classes the teacher is assigned but that have no
 * results are kept with `average: null` so they show as "No results", never as 0%.
 */
export function classBars(rows: AnalyticsAssignment[], classes: Array<{ name: string; studentCount: number }>, period: Period, now = Date.now()): ClassBar[] {
  const acc = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    if (!inPeriod(r.dueAt, period, now) || r.average === null || r.completed === 0) continue;
    const a = acc.get(r.className) ?? { sum: 0, n: 0 };
    a.sum += r.average * r.completed;
    a.n += r.completed;
    acc.set(r.className, a);
  }
  const names = [...new Set([...classes.map((c) => c.name), ...acc.keys()])];
  return names
    .map((name) => {
      const a = acc.get(name);
      return {
        className: name,
        average: a && a.n ? a.sum / a.n : null,
        submissions: a?.n ?? 0,
        students: classes.find((c) => c.name === name)?.studentCount,
      };
    })
    .sort((x, y) => x.className.localeCompare(y.className, undefined, { numeric: true }));
}

/** Open and scheduled assessments, soonest due first. */
export function upcoming(rows: AssignmentRow[], limit = 5) {
  return rows
    .filter((r) => r.status === 'scheduled' || r.status === 'published' || r.status === 'in_progress')
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())
    .slice(0, limit);
}

export function greeting(date = new Date()) {
  const h = date.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export interface TrendHeadline {
  latest: TrendPoint;
  /** Change in average score from the previous plotted assessment, in percentage points; null with one point. */
  delta: number | null;
  previous: TrendPoint | null;
}

/** The most recent assessment with results and how its average moved from the one before it. */
export function trendHeadline(points: TrendPoint[]): TrendHeadline | null {
  if (!points.length) return null;
  const latest = points[points.length - 1];
  const previous = points.length > 1 ? points[points.length - 2] : null;
  return { latest, previous, delta: previous ? Math.round(latest.average) - Math.round(previous.average) : null };
}

export interface ClassCode {
  /** Short identifier such as "9-A". */
  code: string;
  grade: string;
  section: string;
}

/**
 * A short identifier from a class name, only when the name clearly holds a grade number and a
 * single-letter section ("Grade 9 – A", "Class 10-B", "9A"). Anything else returns null so the
 * UI never invents a section.
 */
export function classCode(name: string): ClassCode | null {
  const m = /^(?:(?:grade|class|std\.?|standard|year)\s*)?(\d{1,2})\s*(?:[-–—/]\s*|\s+(?:section\s+)?)?([A-Z])$/i.exec(name.trim());
  if (!m) return null;
  const grade = m[1];
  const section = m[2].toUpperCase();
  return { code: `${grade}-${section}`, grade, section };
}

export type UpcomingStatus = 'open' | 'scheduled' | 'completed';

/** Scheduled before it opens; Completed once every assigned student has submitted; otherwise Open. */
export function upcomingStatus(row: Pick<AssignmentRow, 'status' | 'assigned' | 'completed'>): UpcomingStatus {
  if (row.status === 'scheduled') return 'scheduled';
  if (row.status === 'completed' || (row.assigned > 0 && row.completed >= row.assigned)) return 'completed';
  return 'open';
}

export type AttentionReason =
  | { kind: 'score'; average: number }
  | { kind: 'overdue'; count: number }
  | { kind: 'other'; text: string };

/** Reads the server's reason text ("Average 42%", "2 overdue quizzes"); unknown text is kept as-is. */
export function attentionReason(reason?: string): AttentionReason | null {
  if (!reason) return null;
  const avg = /^Average\s+(\d+(?:\.\d+)?)%$/i.exec(reason.trim());
  if (avg) return { kind: 'score', average: Number(avg[1]) };
  const overdue = /^(\d+)\s+overdue/i.exec(reason.trim());
  if (overdue) return { kind: 'overdue', count: Number(overdue[1]) };
  return { kind: 'other', text: reason };
}
