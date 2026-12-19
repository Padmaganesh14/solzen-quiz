/**
 * Server-side grading from the stored answer key of an immutable quiz version.
 * Pure functions: no AI calls and no trust in client-supplied scores.
 */

import { checkNumeric, type NumericSpec } from '@portal/shared';

export interface KeyedQuestion {
  qid: string;
  correctOptionId: string;
  numeric?: NumericSpec | null;
  marks: number;
  topic: string;
}

export interface GradedAnswer {
  qid: string;
  selectedOptionId: string | null;
  isCorrect: boolean | null;
  marksAwarded: number;
}

/** Whether an answer is right: the keyed option or, for a numeric question, the number (and its unit). */
export const isRight = (q: Pick<KeyedQuestion, 'correctOptionId' | 'numeric'>, selected: string) => (q.numeric ? checkNumeric(q.numeric, selected).isCorrect : selected === q.correctOptionId);

export function gradeAnswer(q: KeyedQuestion, selected: string | null | undefined, negativeMarking: number): GradedAnswer {
  if (!selected) return { qid: q.qid, selectedOptionId: null, isCorrect: null, marksAwarded: 0 };
  const isCorrect = isRight(q, selected);
  return { qid: q.qid, selectedOptionId: selected, isCorrect, marksAwarded: isCorrect ? q.marks : -Math.abs(negativeMarking) };
}

export function gradeAttempt(questions: KeyedQuestion[], answers: Map<string, string | null | undefined>, negativeMarking: number) {
  const graded = questions.map((q) => gradeAnswer(q, answers.get(q.qid), negativeMarking));
  const maxScore = questions.reduce((s, q) => s + q.marks, 0);
  const raw = graded.reduce((s, g) => s + g.marksAwarded, 0);
  // Negative marking can reduce the score to zero but not below.
  const score = Math.max(0, Math.round(raw * 100) / 100);
  const topics = new Map<string, { correct: number; total: number }>();
  questions.forEach((q, i) => {
    const t = topics.get(q.topic) ?? { correct: 0, total: 0 };
    t.total++;
    if (graded[i].isCorrect) t.correct++;
    topics.set(q.topic, t);
  });
  return {
    graded,
    score,
    maxScore,
    percentage: maxScore ? (score / maxScore) * 100 : 0,
    correctCount: graded.filter((g) => g.isCorrect === true).length,
    incorrectCount: graded.filter((g) => g.isCorrect === false).length,
    unansweredCount: graded.filter((g) => g.isCorrect === null).length,
    topicStats: [...topics.entries()].map(([topic, v]) => ({ topic, ...v })),
  };
}

/** What a student may see about a question's answer, given the quiz policy and attempt state. */
export function feedbackPolicy(opts: { immediateFeedback: boolean; showCorrectAnswers: boolean; submitted: boolean; locked: boolean }) {
  const revealNow = opts.submitted || (opts.immediateFeedback && opts.locked);
  return {
    showCorrectness: revealNow,
    showCorrectAnswer: revealNow && opts.showCorrectAnswers,
    // Explanations reveal the answer, so they follow the same rule (correct answers always get theirs).
    showExplanation: revealNow,
  };
}
