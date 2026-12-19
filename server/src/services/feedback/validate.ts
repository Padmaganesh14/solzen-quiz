import { BAND_RULES, BAND_TIP_TYPES, BANNED_WORDS, type ClassBand, type ContentLanguage, type TipType, sameNumericText } from '@portal/shared';
import { fingerprintText } from '../ai/fingerprint';
import type { FeedbackOutput } from './prompt';

/** Feedback as stored and served. Wrong-option explanations are keyed by option text, not letter, so shuffled copies of a question reuse them correctly. */
export interface FeedbackPayload {
  /** Tamil (or unchanged English) question and options for "Read in Tamil"; keyed by the source option text. */
  translation: { question: string; options: Array<{ sourceText: string; text: string }> };
  tips: Array<{ type: TipType; text: string }>;
  whyRight: string[];
  wrongOptions: Array<{ optionText: string; thinking: string; idea: string; workedStep: string }>;
  basics: { idea: string; workedStep: string; buildingBlock: string };
  check: { question: string; options: Array<{ id: string; text: string }>; correctOptionId: string; explanation: string };
  revise: string;
}

export interface QuestionSnapshot {
  text: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
}

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Sentences end at . ! ? or the Devanagari danda, followed by space, or at a line break. Decimals like 0.5 are not split. */
export const sentencesOf = (s: string) => s.split(/(?<=[.!?।])\s+|\n+/).map((x) => x.trim()).filter(Boolean);

const TAMIL = /[஀-௿]/;
const bannedRx = new RegExp(`\\b(${BANNED_WORDS.join('|')})\\b`, 'i');

/**
 * Whether the AI's own solution is the keyed option. Models often add the letter or a full stop
 * ("B. Paris", "Paris.", "B"); that is the same answer, not a dispute. A letter that contradicts
 * the text ("A. Rome" when Rome is B) stays a dispute.
 */
export function solvesToKey(solved: string, q: QuestionSnapshot): boolean {
  if (q.options.length === 1) return sameNumericText(solved.trim().replace(/\.$/, ''), q.options[0].text); // numeric
  const norm = (s: string) => fingerprintText(s).replace(/[.\s]+$/, '');
  const optionFor = (s: string) => q.options.find((o) => norm(o.text) === norm(s))?.id;
  const exact = optionFor(solved);
  if (exact) return exact === q.correctOptionId;
  const m = solved.trim().match(/^\(?([A-Fa-f])\s*(?:[.):]\s*(.*))?$/s);
  if (!m) return false;
  const letter = m[1].toUpperCase();
  return letter === q.correctOptionId && (!m[2]?.trim() || optionFor(m[2]) === letter);
}

/** An AI draft that failed the checks, as a starting point for the teacher. Missing parts are left empty. */
export function draftPayload(out: FeedbackOutput, q: QuestionSnapshot): FeedbackPayload {
  const translated = new Map(out.translation.options.map((o) => [o.id.trim().toUpperCase(), o.text.trim()]));
  return {
    translation: { question: out.translation.question.trim(), options: q.options.map((o) => ({ sourceText: o.text, text: translated.get(o.id) ?? '' })) },
    tips: out.tips.map((t) => ({ type: t.type, text: t.text.trim() })),
    whyRight: out.whyRight.map((s) => s.trim()).filter(Boolean),
    wrongOptions: q.options
      .filter((o) => o.id !== q.correctOptionId)
      .map((o) => {
        const w = out.wrongOptions.find((x) => x.optionId.trim().toUpperCase() === o.id);
        return { optionText: o.text, thinking: w?.yourThinking.trim() ?? '', idea: w?.theIdea.trim() ?? '', workedStep: w?.workedStep.trim() ?? '' };
      }),
    basics: { idea: out.basics.theIdea.trim(), workedStep: out.basics.workedStep.trim(), buildingBlock: out.basics.buildingBlock.trim() },
    check: { question: out.checkQuestion.question.trim(), options: out.checkQuestion.options.map((o) => ({ id: o.id, text: o.text.trim() })), correctOptionId: out.checkQuestion.correctOptionId, explanation: out.checkQuestion.explanation.trim() },
    revise: out.revise.trim(),
  };
}

export interface Validation {
  payload: FeedbackPayload | null;
  /** Problems that fail the class-band rules or the structure; regenerated once, then sent to the teacher. */
  issues: string[];
  /** The AI's own solution differs from the answer key. */
  disputed: boolean;
}

/**
 * Checks AI feedback against the class-band rules (Section 5): total words of each explanation,
 * the longest sentence, banned words, and the structure. Also compares the AI's own solution with
 * the answer key: a mismatch means the explanation could teach the wrong answer, so it is held back.
 */
export function validateFeedback(out: FeedbackOutput, q: QuestionSnapshot, band: ClassBand, language: ContentLanguage): Validation {
  const rules = BAND_RULES[band];
  const issues: string[] = [];
  const correct = q.options.find((o) => o.id === q.correctOptionId);
  const disputed = !correct || !solvesToKey(out.solvedAnswerText, q);

  const checkSentences = (label: string, text: string) => {
    const long = sentencesOf(text).find((s) => wordCount(s) > rules.maxSentenceWords);
    if (long) issues.push(`${label}: a sentence has ${wordCount(long)} words (limit ${rules.maxSentenceWords})`);
    const banned = text.match(bannedRx);
    if (banned) issues.push(`${label}: uses the banned word "${banned[1].toLowerCase()}"`);
  };
  /** Checks for a field that stands on its own (explanations check their parts together). */
  const checkField = (label: string, text: string) => {
    if (language === 'ta' && text.trim() && !TAMIL.test(text)) issues.push(`${label}: not written in Tamil`);
    checkSentences(label, text);
  };
  const checkExplanation = (label: string, parts: string[]) => {
    const words = parts.reduce((n, p) => n + wordCount(p), 0);
    if (words < rules.minWords || words > rules.maxWords) issues.push(`${label}: ${words} words (must be ${rules.minWords}-${rules.maxWords})`);
    if (parts.some((p) => !p.trim())) issues.push(`${label}: a part is empty`);
    if (language === 'ta' && !TAMIL.test(parts.join(' '))) issues.push(`${label}: not written in Tamil`);
    parts.forEach((p) => checkSentences(label, p));
  };

  // Tips: one of each type for the band, so a student never has to get the same type twice in a row.
  const tips = out.tips.filter((t) => t.text.trim());
  for (const type of BAND_TIP_TYPES[band]) if (!tips.some((t) => t.type === type)) issues.push(`tips: no tip of type ${type}`);
  if (new Set(tips.map((t) => t.type)).size !== tips.length) issues.push('tips: two tips share a type');
  tips.forEach((t, i) => checkField(`tip ${i + 1}`, t.text));

  const whyRight = out.whyRight.map((s) => s.trim()).filter(Boolean);
  if (whyRight.length < 2 || whyRight.length > 3) issues.push(`whyRight: ${whyRight.length} steps (must be 2-3)`);
  whyRight.forEach((s, i) => checkField(`whyRight step ${i + 1}`, s));

  // One explanation for every wrong option, built on its wrong idea.
  const wrongIds = q.options.filter((o) => o.id !== q.correctOptionId).map((o) => o.id);
  const byId = new Map(out.wrongOptions.map((w) => [w.optionId.trim().toUpperCase(), w]));
  for (const id of wrongIds) {
    const w = byId.get(id);
    if (!w) issues.push(`wrongOptions: option ${id} has no explanation`);
    else checkExplanation(`option ${id} explanation`, [w.yourThinking, w.theIdea, w.workedStep]);
  }
  checkExplanation('basics explanation', [out.basics.theIdea, out.basics.workedStep, out.basics.buildingBlock]);

  const c = out.checkQuestion;
  const checkTexts = c.options.map((o) => fingerprintText(o.text));
  if (!c.question.trim()) issues.push('checkQuestion: empty question');
  if (c.options.length !== 4 || new Set(c.options.map((o) => o.id)).size !== 4) issues.push('checkQuestion: needs exactly options A-D');
  if (new Set(checkTexts).size !== checkTexts.length || checkTexts.some((t) => !t)) issues.push('checkQuestion: options must be distinct and non-empty');
  if (!c.options.some((o) => o.id === c.correctOptionId)) issues.push('checkQuestion: correct option missing');
  checkField('checkQuestion', c.question);
  if (!c.explanation.trim()) issues.push('checkQuestion: empty explanation');
  checkField('checkQuestion explanation', c.explanation);
  if (!out.revise.trim()) issues.push('revise: empty');
  checkField('revise', out.revise);

  // "Read in Tamil" needs every option translated.
  const tr = out.translation;
  const trById = new Map(tr.options.map((o) => [o.id.trim().toUpperCase(), o.text.trim()]));
  if (!tr.question.trim() || (q.options.length > 1 && q.options.some((o) => !trById.get(o.id)))) issues.push('translation: question or an option is missing');
  if (language === 'ta' && !TAMIL.test(tr.question)) issues.push('translation: question is not in Tamil');

  if (issues.length) return { payload: null, issues, disputed };
  const textOf = (id: string) => q.options.find((o) => o.id === id)!.text;
  return {
    disputed,
    issues,
    payload: {
      translation: { question: tr.question.trim(), options: q.options.map((o) => ({ sourceText: o.text, text: trById.get(o.id) ?? o.text })) },
      tips: tips.map((t) => ({ type: t.type, text: t.text.trim() })),
      whyRight,
      wrongOptions: wrongIds.map((id) => {
        const w = byId.get(id)!;
        return { optionText: textOf(id), thinking: w.yourThinking.trim(), idea: w.theIdea.trim(), workedStep: w.workedStep.trim() };
      }),
      basics: { idea: out.basics.theIdea.trim(), workedStep: out.basics.workedStep.trim(), buildingBlock: out.basics.buildingBlock.trim() },
      check: { question: c.question.trim(), options: c.options.map((o) => ({ id: o.id, text: o.text.trim() })), correctOptionId: c.correctOptionId, explanation: c.explanation.trim() },
      revise: out.revise.trim(),
    },
  };
}
