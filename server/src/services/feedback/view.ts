/**
 * What a student sees after submitting (requirements v1.0, Section 5, "The four feedback cases").
 * Built only from stored content; never calls the AI.
 */
import type { Types } from 'mongoose';
import { checkNumeric, feedbackCaseOf, numericText, type NumericSpec, type Confidence, type ContentLanguage, type FeedbackCase, type TipType } from '@portal/shared';
import { StudentAnswer } from '../../models';
import { fingerprintText } from '../ai/fingerprint';
import type { FeedbackPayload } from './validate';

export interface AnswerState {
  qid: string;
  selectedOptionId: string | null;
  isCorrect: boolean | null;
  confidence?: Confidence | null;
  feedbackCase?: FeedbackCase | null;
  tipType?: TipType | null;
  check?: { selectedOptionId?: string | null; isCorrect?: boolean | null; language?: string | null } | null;
}

interface Question {
  qid: string;
  options: Array<{ id: string; text: string; misconceptionTag?: string | null }>;
  correctOptionId: string;
  numeric?: NumericSpec | null;
  explanation: string;
  topic: string;
}

export interface PersonalFeedback {
  case: FeedbackCase;
  confidence: Confidence | null;
  /** Language of the text below; English when Tamil content isn't ready. */
  language: ContentLanguage;
  /** `ai`: personalised content. `interim`: the wrong idea behind the chosen option, until content is ready. */
  source: 'ai' | 'interim';
  verdict: string;
  tip?: { type: TipType; text: string };
  whyRight?: string[];
  explanation?: { thinking?: string; idea: string; workedStep: string; buildingBlock?: string };
  /** Interim feedback: the one-line wrong idea behind the chosen option. */
  wrongIdea?: string;
  /** Interim feedback when there is no wrong idea to show (right answers, unlabelled options): the approved explanation. */
  interim?: string;
  revise?: string;
  /** This student has reported the explanation shown. */
  reported?: boolean;
  check?: {
    question: string;
    options: Array<{ id: string; text: string }>;
    language: ContentLanguage;
    answered?: { selectedOptionId: string; isCorrect: boolean; correctOptionId: string; explanation: string };
  };
}

/** Section 5: "Not quite. The answer is B." No words such as "easy" or "obviously". `answer` is the letter or, for a numeric question, the number. */
export function verdictOf(isCorrect: boolean, answer: string, language: ContentLanguage, unitProblem: 'missing' | 'wrong' | null = null) {
  if (!isCorrect && unitProblem) {
    if (language === 'ta') return `எண் சரி, ஆனால் அலகு ${unitProblem === 'missing' ? 'இல்லை' : 'தவறு'}. சரியான விடை ${answer}.`;
    return `Your number is right, but the unit is ${unitProblem}. The answer is ${answer}.`;
  }
  if (language === 'ta') return isCorrect ? `சரி. விடை ${answer}.` : `சரியில்லை. சரியான விடை ${answer}.`;
  return isCorrect ? `Correct. The answer is ${answer}.` : `Not quite. The answer is ${answer}.`;
}

/**
 * The personalised feedback for one answered question, or null for an unanswered one.
 * `content` is servable content written in `language` (null → interim); `checkContent` is the
 * content of the language the check question was answered in, when it differs.
 */
export function personalFeedback(q: Question, ans: AnswerState | undefined, content: FeedbackPayload | null, language: ContentLanguage, extra: { checkContent?: FeedbackPayload | null } = {}): PersonalFeedback | null {
  if (!ans?.selectedOptionId || ans.isCorrect === null) return null;
  const fcase = ans.feedbackCase ?? feedbackCaseOf(ans.isCorrect, ans.confidence ?? null);
  if (!fcase) return null;
  const right = fcase === 'right_sure' || fcase === 'right_unsure';
  const confidence = ans.confidence ?? null;
  const typed = q.numeric && checkNumeric(q.numeric, ans.selectedOptionId);
  const verdict = (lang: ContentLanguage) => verdictOf(right, q.numeric ? numericText(q.numeric) : q.correctOptionId, lang, typed && typed.valueCorrect ? typed.unitProblem : null);
  if (!content) {
    // Interim feedback (Section 8, "AI down"): the one-line wrong idea per option, approved with the question, in English.
    const wrongIdea = right ? undefined : q.options.find((o) => o.id === ans.selectedOptionId)?.misconceptionTag?.trim() || undefined;
    return { case: fcase, confidence, language: 'en', source: 'interim', verdict: verdict('en'), ...(wrongIdea ? { wrongIdea } : { interim: q.explanation }), revise: right ? undefined : `Revise ${q.topic}.` };
  }
  const out: PersonalFeedback = { case: fcase, confidence, language, source: 'ai', verdict: verdict(language) };
  if (right) {
    // Both languages offer the same tip types for a band, so the rotation holds in either one.
    const tip = (ans.tipType && content.tips.find((t) => t.type === ans.tipType)) || content.tips[0];
    if (tip) out.tip = tip;
    if (fcase === 'right_unsure') out.whyRight = content.whyRight;
    return out;
  }
  if (fcase === 'wrong_sure') {
    // Built on the wrong idea behind the option they chose (matched by text, so shuffled copies line up).
    // No option stands for a wrong number, so numeric answers get the explanation from the basics.
    const chosen = q.options.find((o) => o.id === ans.selectedOptionId);
    const w = chosen && content.wrongOptions.find((x) => fingerprintText(x.optionText) === fingerprintText(chosen.text));
    out.explanation = w ? { thinking: w.thinking, idea: w.idea, workedStep: w.workedStep } : { idea: content.basics.idea, workedStep: content.basics.workedStep, buildingBlock: content.basics.buildingBlock };
  } else {
    out.explanation = { idea: content.basics.idea, workedStep: content.basics.workedStep, buildingBlock: content.basics.buildingBlock };
  }
  out.revise = content.revise;
  // "Check yourself": once answered, it stays in the language it was answered in.
  const answeredLang = (ans.check?.language as ContentLanguage | undefined) ?? null;
  const checkSource = answeredLang && answeredLang !== language ? extra.checkContent ?? null : content;
  if (checkSource) {
    const c = checkSource.check;
    out.check = { question: c.question, options: c.options, language: answeredLang ?? language };
    if (ans.check?.selectedOptionId) out.check.answered = { selectedOptionId: ans.check.selectedOptionId, isCorrect: Boolean(ans.check.isCorrect), correctOptionId: c.correctOptionId, explanation: c.explanation };
  }
  return out;
}

/**
 * Assigns a tip type to every right answer of an attempt that has none yet, so that a student
 * never gets the same tip type twice in a row (Section 5). Persisted, so the result page is
 * stable. `content` maps qid → content in either language (both offer the same tip types).
 */
export async function assignTips(attemptId: Types.ObjectId, studentId: Types.ObjectId, order: string[], answers: AnswerState[], content: Map<string, FeedbackPayload | null>) {
  const byQid = new Map(answers.map((a) => [a.qid, a]));
  const needing = order.filter((qid) => {
    const a = byQid.get(qid);
    return a && !a.tipType && a.isCorrect === true && content.get(qid)?.tips.length;
  });
  if (!needing.length) return;
  // The student's last tip before this attempt; tips already given inside this attempt are applied in order below.
  const last = await StudentAnswer.findOne({ studentId, attemptId: { $ne: attemptId }, tipAssignedAt: { $type: 'date' } }).sort({ tipAssignedAt: -1 }).select('tipType').lean();
  let prev = (last?.tipType as TipType | null) ?? null;
  const base = Date.now();
  for (const [i, qid] of order.entries()) {
    const a = byQid.get(qid)!;
    if (a?.tipType) {
      prev = a.tipType;
      continue;
    }
    if (!needing.includes(qid)) continue;
    const tips = content.get(qid)!.tips;
    const pick = tips.find((t) => t.type !== prev) ?? tips[0];
    const set = await StudentAnswer.updateOne({ attemptId, qid, tipType: null }, { $set: { tipType: pick.type, tipAssignedAt: new Date(base + i) } });
    // Another request (a second tab) may have assigned it first: show that one.
    a.tipType = set.modifiedCount ? pick.type : (((await StudentAnswer.findOne({ attemptId, qid }).select('tipType').lean())?.tipType as TipType | null) ?? pick.type);
    prev = a.tipType;
  }
}
