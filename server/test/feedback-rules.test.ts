import { describe, expect, it } from 'vitest';
import { BAND_RULES, classBandOf, feedbackCaseOf } from '@portal/shared';
import { fingerprintText, questionFingerprint } from '../src/services/ai/fingerprint';
import { MockGenerator } from '../src/services/ai/generator';
import type { FeedbackOutput, FeedbackParams } from '../src/services/feedback/prompt';
import { sentencesOf, solvesToKey, validateFeedback, wordCount } from '../src/services/feedback/validate';
import { personalFeedback, verdictOf } from '../src/services/feedback/view';

const q = { question: 'What is 0.50 + 0.25?', options: [{ id: 'A', text: '0.75' }, { id: 'B', text: '0.30' }, { id: 'C', text: '75' }, { id: 'D', text: '0.7' }], correctOptionId: 'A' };

describe('question fingerprint (Section 8)', () => {
  it('normalises Unicode, case, spaces, numbers and units', () => {
    expect(fingerprintText('  Ｗhat IS  0.50   kg? ')).toBe('what is 0.5kg?');
    expect(fingerprintText('2.0 cm and 10.05 m')).toBe('2cm and 10.05m');
    expect(fingerprintText('1.500')).toBe('1.5');
    expect(fingerprintText('100')).toBe('100');
  });

  it('keeps symbols, powers and fractions that mean different things apart', () => {
    for (const [a, b] of [['CO', 'Co'], ['5 mW', '5 MW'], ['Mg', 'mg'], ['10²', '102'], ['x²', 'x2'], ['2½', '21/2'], ['10⁻³', '10-3']]) expect(fingerprintText(a)).not.toBe(fingerprintText(b));
    for (const [a, b] of [['10²', '10^2'], ['CO₂', 'CO2'], ['The Rule IS this', 'the rule is this'], ['5 MW', '5MW']]) expect(fingerprintText(a)).toBe(fingerprintText(b));
    const stem = (question: string) => questionFingerprint({ ...q, question });
    expect(stem('Is 10² even?')).not.toBe(stem('Is 102 even?'));
  });

  it('gives shuffled options the same key, and a corrected answer key a new one', () => {
    const shuffled = { question: 'what is 0.5 + 0.25?', options: [{ id: 'A', text: '75' }, { id: 'B', text: '0.75' }, { id: 'C', text: '0.7' }, { id: 'D', text: '0.3' }], correctOptionId: 'B' };
    expect(questionFingerprint(shuffled)).toBe(questionFingerprint(q));
    expect(questionFingerprint({ ...q, correctOptionId: 'D' })).not.toBe(questionFingerprint(q));
    expect(questionFingerprint({ ...q, question: 'What is 0.5 + 0.35?' })).not.toBe(questionFingerprint(q));
  });
});

describe('class bands and feedback cases (Section 5)', () => {
  it('reads the class number from grade levels and class names', () => {
    expect(classBandOf('7')).toBe('6-8');
    expect(classBandOf('Grade 9 – A')).toBe('9-10');
    expect(classBandOf('GRADE 12')).toBe('11-12');
    expect(classBandOf('Class XI')).toBe('11-12');
    expect(classBandOf('8th Std')).toBe('6-8');
    expect(classBandOf('Batch 2026')).toBeNull();
    // Other numbers in the name are not the class.
    expect(classBandOf('Grade XI - 6 PM')).toBe('11-12');
    expect(classBandOf('Batch 7 - Class 11')).toBe('11-12');
    expect(classBandOf('XII 6:30 pm')).toBe('11-12');
    expect(classBandOf('Grade 5')).toBeNull();
    expect(classBandOf('')).toBeNull();
  });

  it('maps correctness and confidence to the four cases; no confidence counts as not sure', () => {
    expect(feedbackCaseOf(true, 'sure')).toBe('right_sure');
    expect(feedbackCaseOf(true, 'not_sure')).toBe('right_unsure');
    expect(feedbackCaseOf(true, 'guessed')).toBe('right_unsure');
    expect(feedbackCaseOf(false, 'sure')).toBe('wrong_sure');
    expect(feedbackCaseOf(false, 'guessed')).toBe('wrong_unsure');
    expect(feedbackCaseOf(false, null)).toBe('wrong_unsure');
    expect(feedbackCaseOf(true, undefined)).toBe('right_unsure');
    expect(feedbackCaseOf(null, 'sure')).toBeNull();
  });

  it('writes verdicts without judgemental words, in English and Tamil', () => {
    expect(verdictOf(false, 'B', 'en')).toBe('Not quite. The answer is B.');
    expect(verdictOf(true, 'A', 'en')).toBe('Correct. The answer is A.');
    expect(verdictOf(false, 'B', 'ta')).toMatch(/[஀-௿]/);
  });
});

describe('feedback validation (Section 5 band rules)', () => {
  const params = (band: FeedbackParams['band'], language: FeedbackParams['language'] = 'en'): FeedbackParams => ({ subject: 'Mathematics', topic: 'Decimals', question: q.question, options: q.options, correctOptionId: 'A', band, language });
  const output = async (band: FeedbackParams['band'], language: FeedbackParams['language'] = 'en') => (await new MockGenerator().feedback(params(band, language))).output;
  const snapshot = { text: q.question, options: q.options, correctOptionId: 'A' };

  it('accepts well-formed content for every band and language, keyed by option text', async () => {
    for (const band of ['6-8', '9-10', '11-12'] as const) {
      for (const lang of ['en', 'ta'] as const) {
        const v = validateFeedback(await output(band, lang), snapshot, band, lang);
        expect(v.issues).toEqual([]);
        expect(v.disputed).toBe(false);
        expect(v.payload!.wrongOptions.map((w) => w.optionText)).toEqual(['0.30', '75', '0.7']);
      }
    }
  });

  it('rejects explanations outside the band length, long sentences and banned words', async () => {
    const base = await output('6-8');
    const tooShort: FeedbackOutput = { ...base, basics: { theIdea: 'Add tenths.', workedStep: '0.5 + 0.25.', buildingBlock: 'decimals' } };
    expect(validateFeedback(tooShort, snapshot, '6-8', 'en').issues.join()).toMatch(/basics explanation: \d+ words \(must be 50-90\)/);

    const longSentence = Array.from({ length: BAND_RULES['6-8'].maxSentenceWords + 3 }, () => 'word').join(' ') + '.';
    const tooLong: FeedbackOutput = { ...base, revise: longSentence, tips: [{ type: 'self_check', text: longSentence }] };
    expect(validateFeedback(tooLong, snapshot, '6-8', 'en').issues.join()).toMatch(/tip 1: a sentence has 15 words \(limit 12\)/);

    const banned: FeedbackOutput = { ...base, whyRight: ['This is obviously right.', 'Add the parts.'] };
    expect(validateFeedback(banned, snapshot, '6-8', 'en').issues.join()).toMatch(/banned word "obviously"/);
  });

  it('flags a missing wrong option, a broken check question and English text in Tamil content', async () => {
    const ta = await output('9-10', 'ta');
    const bad: FeedbackOutput = { ...ta, wrongOptions: ta.wrongOptions.slice(1), checkQuestion: { ...ta.checkQuestion, options: ta.checkQuestion.options.slice(0, 3) }, basics: { theIdea: 'English only here. '.repeat(10), workedStep: 'Still English text here. '.repeat(10), buildingBlock: 'decimals' } };
    const issues = validateFeedback(bad, snapshot, '9-10', 'ta').issues.join('\n');
    expect(issues).toMatch(/option B has no explanation/);
    expect(issues).toMatch(/checkQuestion: needs exactly options A-D/);
    expect(issues).toMatch(/basics explanation: not written in Tamil/);
  });

  it('marks content disputed when the AI solves the question differently from the key', async () => {
    const v = validateFeedback({ ...(await output('9-10')), solvedAnswerText: '0.7' }, snapshot, '9-10', 'en');
    expect(v.disputed).toBe(true);
    // Same answer, written differently, is not a dispute.
    expect(validateFeedback({ ...(await output('9-10')), solvedAnswerText: ' 0.750 ' }, snapshot, '9-10', 'en').disputed).toBe(false);
  });

  it('accepts the keyed answer with its letter or a full stop, and still disputes another option', () => {
    const s = { text: 'Capital of France?', options: [{ id: 'A', text: 'Paris' }, { id: 'B', text: 'Rome' }], correctOptionId: 'A' };
    for (const ok of ['Paris', 'Paris.', 'A. Paris', '(A) Paris', 'A) paris', 'A']) expect(solvesToKey(ok, s), ok).toBe(true);
    for (const no of ['Rome', 'B', 'B. Rome', 'A. Rome', 'B. Paris', 'London', '']) expect(solvesToKey(no, s), no).toBe(false);
  });

  it('offers the same tip types in English and Tamil, and rejects content without them', async () => {
    for (const band of ['6-8', '9-10', '11-12'] as const) {
      const [en, ta] = [await output(band), await output(band, 'ta')];
      expect(en.tips.map((t) => t.type)).toEqual(ta.tips.map((t) => t.type));
      expect(validateFeedback({ ...en, tips: en.tips.slice(1) }, snapshot, band, 'en').issues.join()).toMatch(/tips: no tip of type/);
    }
  });

  it('checks the revise line, the check question and the language of every field', async () => {
    const en = await output('6-8');
    const bad = validateFeedback({ ...en, revise: 'This easy topic.', checkQuestion: { ...en.checkQuestion, question: 'Obviously, which is right?' } }, snapshot, '6-8', 'en').issues.join();
    expect(bad).toMatch(/revise: uses the banned word "easy"/);
    expect(bad).toMatch(/checkQuestion: uses the banned word "obviously"/);
    const ta = await output('6-8', 'ta');
    expect(validateFeedback({ ...ta, revise: 'Revise decimals.' }, snapshot, '6-8', 'ta').issues).toEqual(['revise: not written in Tamil']);
  });

  it('explains the option the student chose when two options differ only in capitals', async () => {
    const options = [{ id: 'A', text: 'CO' }, { id: 'B', text: 'Co' }, { id: 'C', text: 'C' }];
    const out = (await new MockGenerator().feedback({ ...params('9-10'), options, correctOptionId: 'C' })).output;
    out.wrongOptions.forEach((w) => (w.yourThinking = w.yourThinking.replace('[Demo]', `[${w.optionId}]`)));
    const content = validateFeedback(out, { text: q.question, options, correctOptionId: 'C' }, '9-10', 'en').payload!;
    const fb = personalFeedback({ qid: 'x', options, correctOptionId: 'C', explanation: '', topic: 't' }, { qid: 'x', selectedOptionId: 'B', isCorrect: false, confidence: 'sure' }, content, 'en')!;
    expect(fb.explanation!.thinking).toMatch(/^\[B\]/);
  });

  it('counts words and splits sentences without breaking decimals', () => {
    expect(wordCount('  one two\nthree ')).toBe(3);
    expect(sentencesOf('Add 0.5 and 0.25. You get 0.75! Check it?')).toEqual(['Add 0.5 and 0.25.', 'You get 0.75!', 'Check it?']);
  });
});
