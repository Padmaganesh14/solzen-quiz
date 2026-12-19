import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { CheckCircle2, Languages, XCircle } from 'lucide-react';
import type { Confidence, ContentLanguage, FeedbackCase, TipType } from '@portal/shared';
import { Button } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

/*
 * Phase 1 student experience (requirements v1.0, Section 5): how-sure choice, "Read in Tamil",
 * and the four personalised feedback cases with "Check yourself".
 * Tamil labels below are interface text pending review by the Solzen academic team.
 */

type L = ContentLanguage;
const T = {
  howSure: { en: 'How sure are you?', ta: 'நீங்கள் எவ்வளவு உறுதியாக இருக்கிறீர்கள்?' },
  readTamil: { en: 'Read in Tamil', ta: 'தமிழில் படிக்க' },
  readEnglish: { en: 'Read in English', ta: 'Read in English' },
  tamilPending: { en: 'Tamil isn’t ready for this question yet. Showing English.', ta: 'Tamil isn’t ready for this question yet. Showing English.' },
  tip: { en: 'Pro tip', ta: 'பயனுள்ள குறிப்பு' },
  whyRight: { en: 'Why it’s right', ta: 'இது ஏன் சரி' },
  thinking: { en: 'Your thinking', ta: 'உங்கள் எண்ணம்' },
  idea: { en: 'The idea', ta: 'கருத்து' },
  workedStep: { en: 'Worked step', ta: 'செய்து காட்டிய படி' },
  buildingBlock: { en: 'Building block to revise', ta: 'மீண்டும் படிக்க வேண்டிய அடிப்படை' },
  check: { en: 'Check yourself', ta: 'உங்களை சோதியுங்கள்' },
  checkBtn: { en: 'Check', ta: 'சரிபார்' },
  feedbackPending: { en: 'Tamil isn’t ready for this feedback yet. Showing English.', ta: 'Tamil isn’t ready for this feedback yet. Showing English.' },
  next: { en: 'Next', ta: 'அடுத்து' },
  report: { en: 'Report a mistake', ta: 'தவறு இருந்தால் தெரிவிக்க' },
  reported: { en: 'Reported. Thank you.', ta: 'தெரிவிக்கப்பட்டது. நன்றி.' },
  youSaid: { en: 'You said', ta: 'நீங்கள் சொன்னது' },
} satisfies Record<string, Record<L, string>>;

export const CONFIDENCE_LABEL: Record<Confidence, Record<L, string>> = {
  sure: { en: 'Sure', ta: 'உறுதி' },
  not_sure: { en: 'Not sure', ta: 'உறுதியில்லை' },
  guessed: { en: 'Guessed', ta: 'ஊகித்தேன்' },
};
const CONFIDENCES: Confidence[] = ['sure', 'not_sure', 'guessed'];

/** Marks Tamil text with `lang="ta"`: screen readers switch voice and the stylesheet applies Noto Sans Tamil. */
export const langProps = (lang: L) => (lang === 'ta' ? { lang: 'ta' } : {});

/** Sure / Not sure / Guessed, shown after the student picks an answer. */
export function ConfidencePicker({ value, onChange, disabled, lang, name }: { value: Confidence | null | undefined; onChange: (c: Confidence) => void; disabled?: boolean; lang: L; name: string }) {
  return (
    <fieldset className="mt-4" disabled={disabled}>
      <legend className="mb-2 text-[14px] font-medium text-ink" {...langProps(lang)}>{T.howSure[lang]}</legend>
      <div role="radiogroup" aria-label={T.howSure.en} className="grid grid-cols-3 gap-2">
        {CONFIDENCES.map((c) => {
          const on = value === c;
          return (
            <label
              key={c}
              className={clsx(
                'flex min-h-[44px] cursor-pointer items-center justify-center rounded-xl border px-2 text-center text-[14px] font-medium transition-colors duration-150',
                on ? 'border-forest bg-forest text-white' : 'border-line bg-white text-ink hover:border-forest-500/40',
                disabled && 'cursor-default opacity-70',
              )}
            >
              <input type="radio" name={name} className="sr-only" checked={on} onChange={() => onChange(c)} />
              <span {...langProps(lang)}>{CONFIDENCE_LABEL[c][lang]}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ReadInTamilButton({ lang, onToggle, loading }: { lang: L; onToggle: () => void; loading?: boolean }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={lang === 'ta'} disabled={loading} className={clsx('inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors duration-150', lang === 'ta' ? 'border-forest bg-forest-50 text-forest' : 'border-line bg-white text-ink-soft hover:text-forest')}>
      <Languages className="h-4 w-4" aria-hidden />
      {lang === 'ta' ? T.readEnglish.en : <span lang="ta">{T.readTamil.ta}</span>}
    </button>
  );
}
export const tamilPendingText = T.tamilPending.en;

/* ------------------------------ Result page ------------------------------ */

export interface CheckQuestion {
  question: string;
  options: Array<{ id: string; text: string }>;
  language: L;
  answered?: { selectedOptionId: string; isCorrect: boolean; correctOptionId: string; explanation: string };
}

export interface PersonalFeedback {
  case: FeedbackCase;
  confidence: Confidence | null;
  language: L;
  source: 'ai' | 'interim';
  verdict: string;
  tip?: { type: TipType; text: string };
  whyRight?: string[];
  explanation?: { thinking?: string; idea: string; workedStep: string; buildingBlock?: string };
  /** Interim feedback: the one-line wrong idea behind the chosen option, else the approved explanation. */
  wrongIdea?: string;
  interim?: string;
  revise?: string;
  /** This student has reported the explanation shown. */
  reported?: boolean;
  check?: CheckQuestion;
}

function Part({ label, lang, children }: { label: string; lang: L; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[12px] font-semibold uppercase tracking-wide text-ink-muted" {...langProps(lang)}>{label}</p>
      <div className="mt-1 text-[16px] leading-relaxed text-ink" {...langProps(lang)}>{children}</div>
    </div>
  );
}

/** The personalised feedback for one question (Section 5, "The four feedback cases"). */
export function PersonalFeedbackPanel({ fb, attemptId, qid, marksAwarded, requested }: { fb: PersonalFeedback; attemptId: string; qid: string; marksAwarded?: number; requested?: L }) {
  const right = fb.case === 'right_sure' || fb.case === 'right_unsure';
  const lang = fb.language;
  return (
    <div className={clsx('mt-4 space-y-4 rounded-xl border bg-white p-4', right ? 'border-success/30' : 'border-danger/25')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={clsx('flex items-center gap-2 text-[16px] font-semibold', right ? 'text-success' : 'text-danger')} {...langProps(lang)}>
          {right ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <XCircle className="h-5 w-5" aria-hidden />}
          {fb.verdict}
        </p>
        <span className="flex flex-wrap items-center gap-x-3 text-[13px] text-ink-muted">
          {fb.confidence && (
            <span>
              <span {...langProps(lang)}>{T.youSaid[lang]}</span>: <span {...langProps(lang)}>{CONFIDENCE_LABEL[fb.confidence][lang]}</span>
            </span>
          )}
          {marksAwarded !== undefined && <span className="tabular-nums">{marksAwarded > 0 ? '+' : ''}{marksAwarded} mark{Math.abs(marksAwarded) === 1 ? '' : 's'}</span>}
        </span>
      </div>

      {requested === 'ta' && lang === 'en' && <p className="text-[13px] text-ink-muted" role="status">{T.feedbackPending.en}</p>}

      {fb.source === 'interim' ? (
        <>
          {fb.wrongIdea && <Part label={T.thinking[lang]} lang={lang}>{fb.wrongIdea.charAt(0).toUpperCase() + fb.wrongIdea.slice(1)}</Part>}
          {fb.interim && <p className="text-[16px] leading-relaxed text-ink-soft">{fb.interim}</p>}
        </>
      ) : (
        <>
          {fb.whyRight && (
            <Part label={T.whyRight[lang]} lang={lang}>
              <ol className="list-decimal space-y-1 pl-5">{fb.whyRight.map((s, i) => <li key={i}>{s}</li>)}</ol>
            </Part>
          )}
          {fb.explanation?.thinking && <Part label={T.thinking[lang]} lang={lang}>{fb.explanation.thinking}</Part>}
          {fb.explanation && <Part label={T.idea[lang]} lang={lang}>{fb.explanation.idea}</Part>}
          {fb.explanation && <Part label={T.workedStep[lang]} lang={lang}>{fb.explanation.workedStep}</Part>}
          {fb.explanation?.buildingBlock && <Part label={T.buildingBlock[lang]} lang={lang}>{fb.explanation.buildingBlock}</Part>}
          {fb.tip && <Part label={T.tip[lang]} lang={lang}>{fb.tip.text}</Part>}
        </>
      )}
      {/* Each language has its own check question, so a choice made in one must not carry over to the other. */}
      {fb.check && <CheckYourself key={fb.check.language} check={fb.check} attemptId={attemptId} qid={qid} />}
      {fb.revise && <Part label={T.next[lang]} lang={lang}>{fb.revise}</Part>}
      {fb.source === 'ai' && <ReportMistake key={`report-${lang}`} reported={fb.reported} attemptId={attemptId} qid={qid} lang={lang} />}
    </div>
  );
}

/** Tells the teacher that an explanation looks wrong. Each student counts once. */
function ReportMistake({ reported, attemptId, qid, lang }: { reported?: boolean; attemptId: string; qid: string; lang: L }) {
  const qc = useQueryClient();
  const report = useMutation({
    mutationFn: () => api.post(`/student/attempts/${attemptId}/report`, { questionId: qid, language: lang }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['student', 'result', attemptId] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (reported || report.isSuccess) return <p role="status" className="text-[13px] text-ink-muted" {...langProps(lang)}>{T.reported[lang]}</p>;
  return (
    <button type="button" disabled={report.isPending} onClick={() => report.mutate()} className="min-h-[44px] text-[13px] font-medium text-ink-muted underline hover:text-ink">
      <span {...langProps(lang)}>{T.report[lang]}</span>
    </button>
  );
}

/** The follow-up question after a wrong answer: answered once, graded on the server. */
function CheckYourself({ check, attemptId, qid }: { check: CheckQuestion; attemptId: string; qid: string }) {
  const qc = useQueryClient();
  const lang = check.language;
  const [choice, setChoice] = useState<string | null>(null);
  const answer = useMutation({
    mutationFn: () => api.post(`/student/attempts/${attemptId}/check`, { questionId: qid, selectedOptionId: choice, language: lang }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['student', 'result', attemptId] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const done = check.answered;
  return (
    <section className="rounded-xl bg-ivory p-4" aria-label={T.check.en}>
      <p className="text-[12px] font-semibold uppercase tracking-wide text-ink-muted" {...langProps(lang)}>{T.check[lang]}</p>
      <p className="mt-1 text-[16px] font-medium" {...langProps(lang)}>{check.question}</p>
      <div role="radiogroup" aria-label={T.check.en} className="mt-3 space-y-2">
        {check.options.map((o) => {
          const picked = done ? done.selectedOptionId === o.id : choice === o.id;
          const correct = done && done.correctOptionId === o.id;
          return (
            <label key={o.id} className={clsx('flex min-h-[44px] items-center gap-3 rounded-xl border px-3 py-2 text-[15px]', correct ? 'border-success/50 bg-success-50' : picked && done ? 'border-danger/40 bg-danger-50' : picked ? 'border-forest bg-forest-50' : 'border-line bg-white', done ? 'cursor-default' : 'cursor-pointer')}>
              <input type="radio" name={`check-${qid}`} className="h-4 w-4 accent-forest" checked={picked} disabled={Boolean(done)} onChange={() => setChoice(o.id)} />
              <span className="font-semibold">{o.id}.</span> <span {...langProps(lang)}>{o.text}</span>
            </label>
          );
        })}
      </div>
      {done ? (
        <p className={clsx('mt-3 text-[15px]', done.isCorrect ? 'text-success' : 'text-ink')} {...langProps(lang)}>{done.explanation}</p>
      ) : (
        <Button className="mt-3" size="sm" disabled={!choice} loading={answer.isPending} onClick={() => answer.mutate()}>
          <span {...langProps(lang)}>{T.checkBtn[lang]}</span>
        </Button>
      )}
    </section>
  );
}
