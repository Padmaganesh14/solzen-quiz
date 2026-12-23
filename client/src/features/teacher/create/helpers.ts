import type { Material, TeacherLookups } from '../api';

/*
 * Pure helpers for the quiz composer: defaults, remembered preferences, suggestions and the
 * deadline. Nothing here invents data: a suggestion is returned only when it comes from
 * something real (the material's own title or subject, the teacher's only subject, the text the
 * teacher typed); otherwise the result is empty and the teacher is asked.
 */

export const TIME_PRESETS = [15, 30, 45, 60] as const;
export const ATTEMPT_PRESETS = [1, 2, 3] as const;
export const MAX_ATTEMPTS = 20;
export const MAX_DURATION = 600;
export const TOPIC_MAX = 160;

export interface ComposerPrefs {
  durationMinutes: number | null;
  maxAttempts: number;
}
const PREFS_KEY = 'solzen.teacher.quizPrefs';
export const DEFAULT_PREFS: ComposerPrefs = { durationMinutes: null, maxAttempts: 1 };

/** The teacher's last time limit and attempts, remembered in this browser only. */
export function loadPrefs(): ComposerPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<ComposerPrefs> | null;
    if (!raw) return DEFAULT_PREFS;
    const d = raw.durationMinutes;
    const a = raw.maxAttempts;
    return {
      durationMinutes: d === null || (Number.isInteger(d) && d! >= 1 && d! <= MAX_DURATION) ? (d ?? null) : DEFAULT_PREFS.durationMinutes,
      maxAttempts: Number.isInteger(a) && a! >= 1 && a! <= MAX_ATTEMPTS ? a! : DEFAULT_PREFS.maxAttempts,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}
export function savePrefs(p: ComposerPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* storage full or blocked: preferences are a convenience only */
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
export const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const toTimeInput = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Default deadline: seven days from today at 23:59 local time. The teacher confirms it before assigning. */
export function defaultDeadline(now = new Date()) {
  const d = new Date(now);
  d.setDate(d.getDate() + 7);
  return { date: toDateInput(d), time: '23:59' };
}

/** The deadline as a Date, or null when the inputs are incomplete or invalid. */
export function deadlineOf(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const d = new Date(`${date}T${time}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A message when the deadline cannot be used (the server requires it to be after the start, i.e. now). */
export function deadlineProblem(date: string, time: string, now = new Date()): string | null {
  const d = deadlineOf(date, time);
  if (!d) return 'Choose a date and time';
  if (d.getTime() <= now.getTime()) return 'The deadline must be in the future';
  return null;
}

const sentenceCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Topic lines typed in the composer (blank lines ignored). */
export const topicLines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * Title suggestion: the attached material's own title, or the topic the teacher typed. Empty
 * when neither exists, so the teacher is asked instead of being given an invented title.
 */
export function suggestTitle(materials: Array<Pick<Material, 'title'>>, text: string): string {
  if (materials.length === 1) return materials[0].title.trim().slice(0, 160);
  if (materials.length > 1) return '';
  const lines = topicLines(text);
  if (lines.length === 0 || lines.some((l) => l.length > TOPIC_MAX)) return '';
  return sentenceCase(lines.length === 1 ? lines[0] : lines.join(', ')).slice(0, 160);
}

export interface SubjectSuggestion {
  subjectId?: string;
  subjectName: string;
  /** Where the suggestion came from, shown to the teacher. */
  reason: string;
}

/**
 * Subject suggestion, only from reliable sources: the subject the material was saved with (all
 * attached materials must agree), or the teacher's only subject. Otherwise null.
 */
export function suggestSubject(materials: Array<Pick<Material, 'subjectName'>>, lookups?: Pick<TeacherLookups, 'subjects'>): SubjectSuggestion | null {
  const subjects = lookups?.subjects ?? [];
  const match = (name: string) => subjects.find((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase());
  const named = [...new Set(materials.map((m) => m.subjectName?.trim()).filter((n): n is string => Boolean(n)))];
  if (materials.length && named.length === 1 && materials.every((m) => m.subjectName?.trim())) {
    const s = match(named[0]);
    return { subjectId: s?.id, subjectName: s?.name ?? named[0], reason: 'From the material' };
  }
  const mine = subjects.filter((s) => s.mine);
  if (mine.length === 1) return { subjectId: mine[0].id, subjectName: mine[0].name, reason: 'Your subject' };
  return null;
}

/** "Tamil" when the text is mostly Tamil script; otherwise null (keep the current language). */
export function detectLanguage(text: string): 'Tamil' | null {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length < 4) return null;
  const tamil = (text.match(/[\u0B80-\u0BFF]/g) ?? []).length;
  return tamil / letters.length > 0.4 ? 'Tamil' : null;
}

/* The class and deadline chosen while creating a quiz, handed to the Assign dialog (this browser tab only). */
const planKey = (quizId: string) => `solzen.teacher.assignPlan.${quizId}`;
export interface AssignPlan {
  classId: string | null;
  /** ISO date-time. */
  dueAt: string | null;
}
export function savePlan(quizId: string, plan: AssignPlan) {
  try {
    sessionStorage.setItem(planKey(quizId), JSON.stringify(plan));
  } catch {
    /* the Assign dialog then asks for them again */
  }
}
/** The saved plan. A deadline that has passed since is dropped rather than offered. */
export function loadPlan(quizId: string, now = new Date()): AssignPlan | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(planKey(quizId)) ?? 'null') as Partial<AssignPlan> | null;
    if (!raw) return null;
    const due = typeof raw.dueAt === 'string' ? new Date(raw.dueAt).getTime() : Number.NaN;
    return { classId: typeof raw.classId === 'string' ? raw.classId : null, dueAt: due > now.getTime() ? raw.dueAt! : null };
  } catch {
    return null;
  }
}
export function clearPlan(quizId: string) {
  try {
    sessionStorage.removeItem(planKey(quizId));
  } catch {
    /* nothing to clear */
  }
}

/** File type label for an attachment chip. */
export function kindOf(m: Pick<Material, 'originalName'> & { kind?: string }): 'PDF' | 'DOCX' | 'Photos' | 'Text' {
  const name = m.originalName?.toLowerCase() ?? '';
  if (/\.(jpe?g|png)$/.test(name)) return 'Photos';
  if (m.kind === 'docx' || name.endsWith('.docx')) return 'DOCX';
  if (m.kind === 'text' || (!name && m.kind !== 'pdf')) return 'Text';
  return 'PDF';
}
