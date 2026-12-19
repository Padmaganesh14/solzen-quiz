/**
 * Teacher review of explanations, and student reports (requirements v1.0, Sections 5 and 8).
 * Everything here is stored per school; the shared AI explanation is only read.
 */
import type { Types } from 'mongoose';
import { BAND_TIP_TYPES, CONTENT_LANGUAGES, type ClassBand, type ContentLanguage, type FeedbackEditInput, type FeedbackReviewItem, type FeedbackReviewState } from '@portal/shared';
import { badRequest, isDuplicateKeyError, notFound } from '../../lib/errors';
import { FeedbackContent, QuizAssignment, QuizVersion, SchoolFeedback } from '../../models';
import { fingerprintText } from '../ai/fingerprint';
import type { FeedbackOutput } from './prompt';
import { isHidden, keyForQuestion, type VersionQuestion } from './service';
import { draftPayload, type FeedbackPayload } from './validate';

type Id = Types.ObjectId;
export interface ReviewScope {
  institutionId: Id;
  teacherId: Id;
  quizId: Id;
}
interface Entry {
  key: string;
  question: VersionQuestion;
  number: number;
  band: ClassBand;
  language: ContentLanguage;
}

/** Every explanation used by the teacher's own assignments of a quiz, newest version first. */
async function entriesOf(scope: ReviewScope): Promise<Map<string, Entry>> {
  const assignments = await QuizAssignment.find({ institutionId: scope.institutionId, teacherId: scope.teacherId, quizId: scope.quizId, classBand: { $ne: null } })
    .select('quizVersionId classBand')
    .lean();
  const versions = await QuizVersion.find({ _id: { $in: assignments.map((a) => a.quizVersionId) }, institutionId: scope.institutionId }).sort({ version: -1 }).lean();
  const out = new Map<string, Entry>();
  for (const v of versions) {
    const bands = new Set(assignments.filter((a) => a.quizVersionId.equals(v._id)).map((a) => a.classBand as ClassBand));
    for (const [i, question] of (v.questions as unknown as VersionQuestion[]).entries()) {
      for (const band of bands) {
        for (const language of CONTENT_LANGUAGES) {
          const key = keyForQuestion(question, band, language);
          if (!out.has(key)) out.set(key, { key, question, number: i + 1, band, language });
        }
      }
    }
  }
  return out;
}

const snapshotOf = (q: VersionQuestion) => ({ text: q.question, options: q.options.map((o) => ({ id: o.id, text: o.text })), correctOptionId: q.correctOptionId });

type SharedRow = { content?: unknown; draft?: unknown } | null | undefined;
/** The shared explanation, or the held-back draft as a starting point. */
const sharedPayload = (row: SharedRow, q: VersionQuestion): FeedbackPayload | null =>
  (row?.content as FeedbackPayload | null | undefined) ?? (row?.draft ? draftPayload(row.draft as FeedbackOutput, snapshotOf(q)) : null);

async function itemsFor(institutionId: Id, entries: Entry[]): Promise<FeedbackReviewItem[]> {
  const cacheKey = { $in: entries.map((e) => e.key) };
  const [shared, own] = await Promise.all([FeedbackContent.find({ cacheKey }).lean(), SchoolFeedback.find({ institutionId, cacheKey }).lean()]);
  const sharedBy = new Map(shared.map((d) => [d.cacheKey, d]));
  const ownBy = new Map(own.map((d) => [d.cacheKey, d]));
  return entries.map((e) => {
    const s = sharedBy.get(e.key);
    const o = ownBy.get(e.key);
    const content = (o?.content as FeedbackPayload | null | undefined) ?? sharedPayload(s, e.question);
    let state: FeedbackReviewState = 'preparing';
    if (isHidden(o)) state = 'hidden';
    else if (o?.content) state = 'edited';
    else if (s?.status === 'ready' || s?.source === 'teacher') state = 'ready';
    else if (s?.status === 'needs_review' || s?.status === 'disputed') state = s.status;
    return {
      key: e.key,
      number: e.number,
      question: e.question.question,
      options: e.question.options.map((x) => ({ id: x.id, text: x.text })),
      correctOptionId: e.question.correctOptionId,
      band: e.band,
      language: e.language,
      state,
      issues: state === 'needs_review' || state === 'disputed' ? (s?.issues ?? []) : [],
      reports: o?.reporterIds.length ?? 0,
      edited: Boolean(o?.content),
      content: content ? { tips: content.tips, whyRight: content.whyRight, wrongOptions: content.wrongOptions, basics: content.basics, check: content.check as FeedbackEditInput['check'], revise: content.revise } : null,
    };
  });
}

const NEEDS_TEACHER = new Set<FeedbackReviewState>(['needs_review', 'disputed', 'hidden']);

/** A quiz's explanations, those waiting for the teacher first. */
export async function feedbackReview(scope: ReviewScope) {
  const items = await itemsFor(scope.institutionId, [...(await entriesOf(scope)).values()]);
  const rank = (i: FeedbackReviewItem) => (NEEDS_TEACHER.has(i.state) ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || a.number - b.number || a.band.localeCompare(b.band) || a.language.localeCompare(b.language));
}

async function entryOf(scope: ReviewScope, key: string) {
  const entry = (await entriesOf(scope)).get(key);
  if (!entry) throw notFound('Explanation not found');
  return entry;
}
const itemOf = async (scope: ReviewScope, entry: Entry) => (await itemsFor(scope.institutionId, [entry]))[0];

async function upsertSchool(institutionId: Id, cacheKey: string, update: Record<string, unknown>) {
  const run = () => SchoolFeedback.updateOne({ institutionId, cacheKey }, update, { upsert: true });
  // Two first writes at once: the second finds the row the other one created.
  await run().catch((err) => (isDuplicateKeyError(err) ? run() : Promise.reject(err)));
}

/** Saves the school's own version. It replaces the shared explanation for this school only, and clears reports. */
export async function saveSchoolFeedback(scope: ReviewScope, key: string, input: FeedbackEditInput) {
  const entry = await entryOf(scope, key);
  const q = entry.question;
  const wrong = q.options.filter((o) => o.id !== q.correctOptionId);
  const wrongOptions = wrong.map((o) => {
    const w = input.wrongOptions.find((x) => fingerprintText(x.optionText) === fingerprintText(o.text));
    if (!w) throw badRequest('Write an explanation for every wrong option');
    return { ...w, optionText: o.text };
  });
  // Every band has fixed tip types, so that a student never gets the same type twice in a row.
  const types = (list: readonly string[]) => [...list].sort().join();
  if (types(input.tips.map((t) => t.type)) !== types(BAND_TIP_TYPES[entry.band])) throw badRequest('Keep one tip of each type');
  if (new Set(input.check.options.map((o) => fingerprintText(o.text))).size !== input.check.options.length) throw badRequest('The options of the check question must be different');
  const [shared, own] = await Promise.all([FeedbackContent.findOne({ cacheKey: key }).lean(), SchoolFeedback.findOne({ institutionId: scope.institutionId, cacheKey: key }).lean()]);
  const base = (own?.content as FeedbackPayload | null | undefined) ?? sharedPayload(shared, q);
  const content: FeedbackPayload = { ...input, wrongOptions, translation: base?.translation ?? { question: '', options: [] } };
  await upsertSchool(scope.institutionId, key, { $set: { content, editedBy: scope.teacherId, editedAt: new Date(), reporterIds: [] } });
  return itemOf(scope, entry);
}

/** The teacher has read a reported explanation and it is right: show it again. */
export async function keepReportedFeedback(scope: ReviewScope, key: string) {
  const entry = await entryOf(scope, key);
  await SchoolFeedback.updateOne({ institutionId: scope.institutionId, cacheKey: key }, { $set: { reporterIds: [] } });
  return itemOf(scope, entry);
}

/** Drops the school's version and goes back to the shared explanation. */
export async function discardSchoolFeedback(scope: ReviewScope, key: string) {
  const entry = await entryOf(scope, key);
  await SchoolFeedback.updateOne({ institutionId: scope.institutionId, cacheKey: key }, { $set: { content: null, editedBy: scope.teacherId, editedAt: new Date(), reporterIds: [] } });
  return itemOf(scope, entry);
}

/** One report per student and explanation. `hidden` is true when this report hid it. */
export async function reportFeedback(institutionId: Id, studentId: Id, q: VersionQuestion, band: ClassBand, language: ContentLanguage) {
  const cacheKey = keyForQuestion(q, band, language);
  const read = () => SchoolFeedback.findOne({ institutionId, cacheKey }).select('reporterIds').lean();
  const before = await read();
  await upsertSchool(institutionId, cacheKey, { $addToSet: { reporterIds: studentId } });
  return { hidden: !isHidden(before) && isHidden(await read()) };
}
