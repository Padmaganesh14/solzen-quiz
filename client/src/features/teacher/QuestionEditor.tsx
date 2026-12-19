import clsx from 'clsx';
import { ArrowDown, ArrowUp, CheckCircle2, RefreshCw, Trash2 } from 'lucide-react';
import { BLOOM_LEVELS, CLASS_BANDS, numericSpecSchema, numericText, type AnswerCheckView, type BloomLevel, type ClassBand, type Difficulty, type NumericSpec } from '@portal/shared';
import { Badge, Button, Notice } from '@/components/ui';
import type { EditableQuestion } from './api';

const IDS = ['A', 'B', 'C', 'D', 'E', 'F'];

export function blankQuestion(optionCount = 4, marks = 1, topic = ''): EditableQuestion {
  return { question: '', options: IDS.slice(0, optionCount).map((id) => ({ id, text: '' })), correctOptionId: 'A', explanation: '', topic, difficulty: 'Medium', marks };
}

/** A question the student answers by typing a number. */
export const blankNumericQuestion = (marks = 1, topic = ''): EditableQuestion => ({ ...blankQuestion(0, marks, topic), numeric: { answer: '' } });

/** Client-side mirror of the server checks so teachers see problems before saving. */
export function questionProblems(q: EditableQuestion): string[] {
  const p: string[] = [];
  if (q.question.trim().length < 8) p.push('Question text is too short');
  if (q.numeric) {
    const r = numericSpecSchema.safeParse(q.numeric);
    if (!r.success) p.push(...r.error.issues.map((i) => i.message));
  } else {
    if (q.options.some((o) => !o.text.trim())) p.push('Every option needs text');
    const texts = q.options.map((o) => o.text.trim().toLowerCase());
    if (new Set(texts).size !== texts.length) p.push('Options must be distinct');
    if (!q.options.some((o) => o.id === q.correctOptionId)) p.push('Choose the correct option');
  }
  if (q.explanation.trim().length < 20) p.push('Explanation must be at least 20 characters');
  if (!q.topic.trim()) p.push('Topic is required');
  return p;
}

interface Props {
  index: number;
  total: number;
  value: EditableQuestion;
  onChange: (q: EditableQuestion) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
  readOnly?: boolean;
  /** How the saved answer compares with the separate check. Left out while the question has unsaved changes. */
  check?: AnswerCheckView;
  onConfirmAnswer?: () => void;
  confirming?: boolean;
}

function AnswerCheckNotice({ check, answer, onConfirm, confirming }: { check: AnswerCheckView; answer: string; onConfirm?: () => void; confirming?: boolean }) {
  if (check.status !== 'differs' && check.status !== 'failed') return null;
  const text =
    check.status === 'failed'
      ? 'We couldn’t check this answer automatically. Check it yourself before you publish.'
      : check.solvedOptionId || check.solvedValue
        ? `We solved this question separately and got ${check.solvedOptionId || check.solvedValue}, not ${answer}. Correct the question, or confirm your answer.`
        : 'We solved this question separately and found no single right option. Correct the question, or confirm your answer.';
  return (
    <div className="mt-4">
      <Notice tone="warning" title="Check answer">
        <p>{text}</p>
        {onConfirm && <Button className="mt-2" size="sm" variant="secondary" loading={confirming} onClick={onConfirm}>{`Confirm ${answer} is correct`}</Button>}
      </Notice>
    </div>
  );
}

/** The answer of a numeric question. Exact unless the teacher allows a difference. */
function NumericFields({ index, value: n, readOnly, onChange }: { index: number; value: NumericSpec; readOnly?: boolean; onChange: (n: NumericSpec) => void }) {
  const field = (key: 'answer' | 'tolerance' | 'unit', label: string, placeholder: string) => (
    <div>
      <label className="label" htmlFor={`${key}-${index}`}>{label}</label>
      <input id={`${key}-${index}`} className="input" maxLength={key === 'unit' ? 20 : 40} placeholder={placeholder} value={n[key] ?? ''} readOnly={readOnly} onChange={(e) => onChange({ ...n, [key]: e.target.value })} />
    </div>
  );
  return (
    <fieldset className="mt-4">
      <legend className="label">Answer. Students type a number.</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {field('answer', 'Correct number', 'e.g. 12.5')}
        {field('unit', 'Unit (optional)', 'e.g. cm')}
        {field('tolerance', 'Accept a difference of (optional)', 'Exact')}
      </div>
      <label className="mt-3 flex items-center gap-2 text-[14px]">
        <input type="checkbox" className="h-4 w-4 accent-forest" checked={Boolean(n.unitRequired)} disabled={readOnly || !n.unit?.trim()} onChange={(e) => onChange({ ...n, unitRequired: e.target.checked })} />
        Students must write the unit too
      </label>
      <p className="mt-1.5 text-[13px] text-ink-muted">20, 20.0 and 40/2 count as the same number. Students always see the unit next to the answer box.</p>
    </fieldset>
  );
}

export function QuestionEditor({ index, total, value: q, onChange, onRemove, onMove, onRegenerate, regenerating, readOnly, check, onConfirmAnswer, confirming }: Props) {
  const problems = questionProblems(q);
  const set = (patch: Partial<EditableQuestion>) => onChange({ ...q, ...patch });
  return (
    <article className={clsx('surface p-4 sm:p-5', problems.length && 'border-warning/40')} aria-label={`Question ${index + 1}`}>
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-md bg-forest text-[13px] font-semibold text-gold">{index + 1}</span>
        <Badge tone="forest">{q.topic || 'No topic'}</Badge>
        <Badge>{q.difficulty}</Badge>
        <Badge>{q.marks} mark{q.marks === 1 ? '' : 's'}</Badge>
        {q.sourcePage && <Badge>Page {q.sourcePage}</Badge>}
        {check?.status === 'checking' && <Badge>Checking answer…</Badge>}
        {check?.status === 'agrees' && <Badge tone="success">Answer checked</Badge>}
        {check?.status === 'confirmed' && <Badge tone="success">Answer confirmed</Badge>}
        {!readOnly && (
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="ghost" icon={ArrowUp} aria-label="Move up" disabled={index === 0} onClick={() => onMove(-1)} />
            <Button size="sm" variant="ghost" icon={ArrowDown} aria-label="Move down" disabled={index === total - 1} onClick={() => onMove(1)} />
            {onRegenerate && (
              <Button size="sm" variant="ghost" icon={RefreshCw} loading={regenerating} onClick={onRegenerate}>
                <span className="hidden sm:inline">Regenerate</span>
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove question" className="text-danger hover:bg-danger-50 hover:text-danger" onClick={onRemove} />
          </div>
        )}
      </header>

      <label className="label" htmlFor={`q-${index}`}>Question</label>
      <textarea id={`q-${index}`} className="input min-h-[72px]" value={q.question} readOnly={readOnly} onChange={(e) => set({ question: e.target.value })} />

      {q.numeric ? <NumericFields index={index} value={q.numeric} readOnly={readOnly} onChange={(numeric) => set({ numeric: numeric.unit?.trim() ? numeric : { ...numeric, unitRequired: false } })} /> : <fieldset className="mt-4">
        <legend className="label">Options. Select the correct answer.</legend>
        <div className="space-y-2">
          {q.options.map((o, i) => {
            const correct = o.id === q.correctOptionId;
            return (
              <div key={o.id} className={clsx('flex items-center gap-2 rounded-lg border px-2 py-1.5', correct ? 'border-success/40 bg-success-50/60' : 'border-line')}>
                <label className="flex shrink-0 cursor-pointer items-center gap-2 pl-1">
                  <input type="radio" name={`correct-${index}`} checked={correct} disabled={readOnly} onChange={() => set({ correctOptionId: o.id })} className="h-4 w-4 accent-forest" aria-label={`Mark option ${o.id} correct`} />
                  <span className="w-5 text-[13px] font-semibold text-ink-soft">{o.id}</span>
                </label>
                <input
                  className="min-w-0 flex-1 bg-transparent px-1 py-1 text-[14.5px] outline-none"
                  value={o.text}
                  readOnly={readOnly}
                  aria-label={`Option ${o.id}`}
                  onChange={(e) => set({ options: q.options.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })}
                />
                {correct ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Correct answer" />
                ) : (
                  // Teacher-only label of the misconception this distractor represents; never shown to students.
                  <input
                    className="hidden w-[38%] min-w-0 rounded-md border border-line bg-ivory/60 px-2 py-1 text-[12.5px] text-ink-soft outline-none placeholder:text-ink-muted/70 focus:border-forest-500 sm:block"
                    value={o.misconceptionTag ?? ''}
                    readOnly={readOnly}
                    maxLength={80}
                    placeholder="Misconception (optional)"
                    aria-label={`Misconception for option ${o.id}`}
                    onChange={(e) => set({ options: q.options.map((x, j) => (j === i ? { ...x, misconceptionTag: e.target.value || undefined } : x)) })}
                  />
                )}
              </div>
            );
          })}
        </div>
      </fieldset>}
      {check && <AnswerCheckNotice check={check} answer={q.numeric ? numericText(q.numeric) : q.correctOptionId} onConfirm={readOnly ? undefined : onConfirmAnswer} confirming={confirming} />}

      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_160px_110px]">
        <div className="sm:col-span-3">
          <label className="label" htmlFor={`exp-${index}`}>Explanation</label>
          <textarea id={`exp-${index}`} className="input min-h-[64px]" value={q.explanation} readOnly={readOnly} onChange={(e) => set({ explanation: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor={`topic-${index}`}>Topic</label>
          <input id={`topic-${index}`} className="input" value={q.topic} readOnly={readOnly} onChange={(e) => set({ topic: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor={`diff-${index}`}>Difficulty</label>
          <select id={`diff-${index}`} className="input" value={q.difficulty} disabled={readOnly} onChange={(e) => set({ difficulty: e.target.value as Difficulty })}>
            <option>Easy</option>
            <option>Medium</option>
            <option>Hard</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`marks-${index}`}>Marks</label>
          <input id={`marks-${index}`} className="input" type="number" min={0.25} step={0.25} value={q.marks} readOnly={readOnly} onChange={(e) => set({ marks: Number(e.target.value) })} />
        </div>
        <div>
          <label className="label" htmlFor={`concept-${index}`}>Concept (optional)</label>
          <input id={`concept-${index}`} className="input" maxLength={80} value={q.conceptTag ?? ''} readOnly={readOnly} onChange={(e) => set({ conceptTag: e.target.value || undefined })} />
        </div>
        <div>
          <label className="label" htmlFor={`bloom-${index}`}>Thinking level</label>
          <select id={`bloom-${index}`} className="input" value={q.bloomLevel ?? ''} disabled={readOnly} onChange={(e) => set({ bloomLevel: (e.target.value || undefined) as BloomLevel | undefined })}>
            <option value="">Not set</option>
            {BLOOM_LEVELS.map((b) => <option key={b} value={b}>{b.charAt(0).toUpperCase() + b.slice(1)}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`band-${index}`}>Class</label>
          <select id={`band-${index}`} className="input" value={q.classBand ?? ''} disabled={readOnly} onChange={(e) => set({ classBand: (e.target.value || undefined) as ClassBand | undefined })}>
            <option value="">Not set</option>
            {CLASS_BANDS.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
      </div>

      {problems.length > 0 && !readOnly && (
        <ul className="mt-3 list-inside list-disc text-[13px] text-warning">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
    </article>
  );
}
