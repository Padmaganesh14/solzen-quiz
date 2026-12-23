import { useState } from 'react';
import { useController, type UseFormReturn } from 'react-hook-form';
import { SUGGESTED_SUBJECTS, feedbackFlagsOf, feedbackModeOf, type FeedbackMode } from '@portal/shared';
import { Checkbox, Input, Select } from '@/components/ui';
import type { QuizSettingsValues, TeacherLookups } from './api';

const OTHER = '__other__';
const norm = (v: string) => v.trim().toLowerCase();

/**
 * Subject picker. Options are the institution's subjects (the teacher's own first) plus common
 * suggestions; "Other…" reveals a text box. Choosing nothing leaves `subjectName` empty so the
 * schema reports "Please select a subject"; no subject is ever filled in by default.
 */
export function SubjectField({ form, lookups, className }: { form: UseFormReturn<QuizSettingsValues>; lookups?: TeacherLookups; className?: string }) {
  const { setValue, watch, formState } = form;
  // useController's ref only exposes focus(), so react-hook-form can focus this field when it is
  // invalid without ever reading the <select>'s internal option values back into the form.
  const { field } = useController({ name: 'subjectName', control: form.control });
  const subjectId = watch('subjectId');
  const subjectName = field.value ?? '';
  const institution = lookups?.subjects ?? [];
  const mine = institution.filter((s) => s.mine);
  const others = institution.filter((s) => !s.mine);
  const suggested = SUGGESTED_SUBJECTS.filter((n) => !institution.some((s) => norm(s.name) === norm(n)));
  const isKnownName = (n: string) => suggested.some((x) => norm(x) === norm(n));
  // "Other…" mode: chosen explicitly, or derived from a saved custom subject (works after form.reset()).
  const [otherChosen, setOtherChosen] = useState(false);
  const custom = otherChosen || (Boolean(subjectName.trim()) && !subjectId && !isKnownName(subjectName));

  const value = subjectId ? `id:${subjectId}` : custom ? OTHER : subjectName && isKnownName(subjectName) ? `name:${suggested.find((x) => norm(x) === norm(subjectName))}` : '';
  const error = formState.errors.subjectName?.message;
  // Re-validate after the first submit attempt, matching react-hook-form's default reValidateMode.
  const opts = { shouldDirty: true, shouldValidate: formState.isSubmitted } as const;

  const choose = (v: string) => {
    if (v === OTHER) {
      setOtherChosen(true);
      setValue('subjectId', undefined, opts);
      setValue('subjectName', '', opts);
      return;
    }
    setOtherChosen(false);
    if (v.startsWith('id:')) {
      const s = institution.find((x) => x.id === v.slice(3));
      setValue('subjectId', s?.id, opts);
      setValue('subjectName', s?.name ?? '', opts);
    } else {
      setValue('subjectId', undefined, opts);
      setValue('subjectName', v.startsWith('name:') ? v.slice(5) : '', opts);
    }
  };

  return (
    <div className={className}>
      <Select
        label="Subject"
        required
        id="quiz-subject"
        name="subjectName"
        ref={custom ? undefined : field.ref}
        onBlur={field.onBlur}
        value={value}
        onChange={(ev) => choose(ev.target.value)}
        error={custom ? undefined : error}
        aria-describedby={!custom && error ? 'quiz-subject-error' : undefined}
      >
        <option value="">Select a subject</option>
        {mine.length > 0 && (
          <optgroup label="Your subjects">
            {mine.map((s) => <option key={s.id} value={`id:${s.id}`}>{s.name}</option>)}
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label={mine.length ? 'Other institution subjects' : 'Institution subjects'}>
            {others.map((s) => <option key={s.id} value={`id:${s.id}`}>{s.name}</option>)}
          </optgroup>
        )}
        {suggested.length > 0 && (
          <optgroup label="Suggested subjects">
            {suggested.map((n) => <option key={n} value={`name:${n}`}>{n}</option>)}
          </optgroup>
        )}
        <option value={OTHER}>Other…</option>
      </Select>
      {custom && (
        <Input
          className="mt-2"
          label="Subject name"
          id="quiz-subject-custom"
          placeholder="e.g. Organic Chemistry"
          maxLength={80}
          autoFocus
          error={error}
          name="subjectName"
          ref={field.ref}
          value={subjectName}
          onBlur={field.onBlur}
          onChange={(ev) => field.onChange(ev.target.value)}
        />
      )}
    </div>
  );
}

const FEEDBACK_HINT: Record<FeedbackMode, string> = {
  INSTANT: 'Students check each answer and see the result straight away. Checked answers can’t be changed.',
  END_OF_QUIZ: 'Correct answers and explanations are revealed after the examination is submitted.',
  SCORE_ONLY: 'Students see their score and which answers were right or wrong, never the correct options or explanations.',
};

const DURATION_PRESETS = [10, 15, 20, 30, 45, 60, 90];

/**
 * Examination duration: common presets or a custom number of minutes. The value is stored as
 * `durationMinutes` (null = no limit); the server starts the timer when a student enters the
 * examination and computes the deadline itself.
 */
function DurationField({ form }: { form: UseFormReturn<QuizSettingsValues> }) {
  const { field, fieldState } = useController({ name: 'durationMinutes', control: form.control });
  const value = field.value ?? null;
  const [customChosen, setCustomChosen] = useState(false);
  const custom = customChosen || (value !== null && !DURATION_PRESETS.includes(value));
  const selectValue = custom ? 'custom' : value === null ? 'none' : String(value);
  const opts = { shouldDirty: true, shouldValidate: form.formState.isSubmitted } as const;
  return (
    <div>
      <Select
        label="Duration"
        id="quiz-duration"
        hint={value ? `The timer starts when a student enters the examination.` : 'Students can take as long as they like until the due time.'}
        value={selectValue}
        onChange={(ev) => {
          const v = ev.target.value;
          setCustomChosen(v === 'custom');
          if (v === 'custom') form.setValue('durationMinutes', value ?? 25, opts);
          else form.setValue('durationMinutes', v === 'none' ? null : Number(v), opts);
        }}
      >
        <option value="none">No time limit</option>
        {DURATION_PRESETS.map((m) => <option key={m} value={m}>{m} minutes</option>)}
        <option value="custom">Custom…</option>
      </Select>
      {custom && (
        <Input
          className="mt-2"
          label="Custom duration (minutes)"
          id="quiz-duration-custom"
          type="number"
          min={1}
          max={600}
          ref={field.ref}
          value={value ?? ''}
          onBlur={field.onBlur}
          onChange={(ev) => field.onChange(ev.target.value === '' || Number.isNaN(Number(ev.target.value)) ? null : Number(ev.target.value))}
          error={fieldState.error?.message}
        />
      )}
    </div>
  );
}

/** Assessment policy fields shared by the builder and the editor. */
/**
 * `hideEssentials`: the quiz composer asks for title, subject, time limit and attempts itself, so
 * its Advanced settings show only the remaining fields. The editor shows everything (default).
 */
export function QuizSettingsFields({ form, lookups, showDifficulty = true, totalMarks, hideEssentials = false }: { form: UseFormReturn<QuizSettingsValues>; lookups?: TeacherLookups; showDifficulty?: boolean; totalMarks?: number; hideEssentials?: boolean }) {
  const { register, formState, watch, setValue } = form;
  const e = formState.errors;
  const immediate = watch('immediateFeedback');
  // The three feedback modes are stored as the two long-standing flags, so older quizzes keep their behaviour.
  const mode = feedbackModeOf({ immediateFeedback: immediate, showCorrectAnswers: watch('showCorrectAnswers') });
  const setMode = (m: FeedbackMode) => {
    const flags = feedbackFlagsOf(m, true);
    setValue('immediateFeedback', flags.immediateFeedback, { shouldDirty: true });
    setValue('showCorrectAnswers', flags.showCorrectAnswers, { shouldDirty: true });
  };
  const terminate = watch('violationPolicy') === 'TERMINATE_ATTEMPT';
  const sequential = watch('navigationPolicy') === 'sequential';
  const passing = watch('passingPercentage');
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {!hideEssentials && <Input label="Quiz title" id="quiz-title" required className="sm:col-span-2 lg:col-span-4" error={e.title?.message} {...register('title')} />}
      {!hideEssentials && <SubjectField form={form} lookups={lookups} className="sm:col-span-2" />}
      <Input label="Language" error={e.language?.message} {...register('language')} />
      {showDifficulty ? (
        <Select label="Difficulty" {...register('difficulty')}>
          <option value="Mixed">Mixed (30% easy, 50% medium, 20% hard)</option>
          <option>Easy</option>
          <option>Medium</option>
          <option>Hard</option>
        </Select>
      ) : <div />}
      <Input label="Marks per question" type="number" step="0.25" min={0.25} error={e.marksPerQuestion?.message} {...register('marksPerQuestion', { valueAsNumber: true })} />
      <Input label="Negative marking" hint="Marks deducted per wrong answer (0 = off)" type="number" step="0.25" min={0} error={e.negativeMarking?.message} {...register('negativeMarking', { valueAsNumber: true })} />
      {!hideEssentials && <DurationField form={form} />}
      {!hideEssentials && <Input label="Maximum attempts" type="number" min={1} max={20} error={e.maxAttempts?.message} {...register('maxAttempts', { valueAsNumber: true })} />}
      <Select label="Question display" className="sm:col-span-2" disabled={sequential} hint={sequential ? 'Sequential examinations show one question at a time.' : undefined} {...register('displayMode')}>
        <option value="one">One question at a time</option>
        <option value="list">All questions on one page</option>
      </Select>
      <div className="space-y-3 sm:col-span-2 lg:col-span-2">
        <Select label="Feedback mode" id="quiz-feedback-mode" value={mode} onChange={(ev) => setMode(ev.target.value as FeedbackMode)} hint={FEEDBACK_HINT[mode]}>
          <option value="INSTANT">Instant: after each checked answer</option>
          <option value="END_OF_QUIZ">End of quiz: answers after submission</option>
          <option value="SCORE_ONLY">Score only: never reveal answers</option>
        </Select>
        <Checkbox label="Shuffle questions" description="Each student gets the questions in a different order." {...register('shuffleQuestions')} />
        {immediate && <Checkbox label="Show correct answers" description="Reveal the correct option and explanation for wrong answers." {...register('showCorrectAnswers')} />}
      </div>

      <fieldset className="mt-2 grid gap-4 border-t border-line pt-4 sm:col-span-2 sm:grid-cols-2 lg:col-span-4 lg:grid-cols-4">
        <legend className="sr-only">Examination settings</legend>
        <div className="sm:col-span-2 lg:col-span-4">
          <p className="text-[14px] font-semibold">Examination</p>
          <p className="text-[12.5px] text-ink-muted">
            {totalMarks !== undefined ? `Total marks: ${totalMarks}. ` : 'Total marks = number of questions × marks per question. '}
            Times, marks and violations are enforced by the server; browser restrictions are best effort.
          </p>
        </div>
        <Input
          label="Pass mark (%)"
          hint={passing === null || passing === undefined ? 'Empty: no pass/fail' : totalMarks ? `${Math.round((passing / 100) * totalMarks * 100) / 100} of ${totalMarks} marks` : 'Percentage of total marks'}
          type="number"
          min={0}
          max={100}
          step="1"
          error={e.passingPercentage?.message}
          {...register('passingPercentage', { setValueAs: (v) => (v === '' || v === null || Number.isNaN(Number(v)) ? null : Number(v)) })}
        />
        <Select label="Navigation" {...register('navigationPolicy')}>
          <option value="free">Free: move between questions</option>
          <option value="sequential">Sequential: forward only</option>
        </Select>
        <Select label="On a violation" {...register('violationPolicy')}>
          <option value="WARNING_ONLY">Warn and record only</option>
          <option value="TERMINATE_ATTEMPT">End the attempt at the limit</option>
        </Select>
        <Input label="Violations allowed" hint={terminate ? 'The attempt ends when this many are recorded' : 'Used when ending attempts'} type="number" min={1} max={20} disabled={!terminate} error={e.violationLimit?.message} {...register('violationLimit', { valueAsNumber: true })} />
        <Select label="If the page is reloaded" className="sm:col-span-2" {...register('recoveryPolicy')}>
          <option value="ALLOW_RESUME">Let the student resume (timer keeps running)</option>
          <option value="TERMINATE_ON_REFRESH">End the attempt and submit saved answers</option>
        </Select>
        <div className="sm:col-span-2 lg:pt-6">
          <Checkbox label="Require full screen" description="Students are asked to stay in full screen; leaving it counts as a violation." {...register('requireFullscreen')} />
        </div>
      </fieldset>
    </div>
  );
}

export const DEFAULT_SETTINGS: QuizSettingsValues = {
  title: '',
  subjectId: undefined,
  subjectName: '',
  language: 'English',
  difficulty: 'Mixed',
  marksPerQuestion: 1,
  negativeMarking: 0,
  durationMinutes: null,
  maxAttempts: 1,
  immediateFeedback: false,
  showCorrectAnswers: true,
  displayMode: 'one',
  shuffleQuestions: true,
  passingPercentage: 40,
  navigationPolicy: 'free',
  requireFullscreen: false,
  violationPolicy: 'WARNING_ONLY',
  violationLimit: 3,
  recoveryPolicy: 'ALLOW_RESUME',
};
