import { useState } from 'react';
import { useController, type UseFormReturn } from 'react-hook-form';
import { SUGGESTED_SUBJECTS } from '@portal/shared';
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

/** Assessment policy fields shared by the builder and the editor. */
export function QuizSettingsFields({ form, lookups, showDifficulty = true }: { form: UseFormReturn<QuizSettingsValues>; lookups?: TeacherLookups; showDifficulty?: boolean }) {
  const { register, formState, watch } = form;
  const e = formState.errors;
  const immediate = watch('immediateFeedback');
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Input label="Quiz title" id="quiz-title" required className="sm:col-span-2 lg:col-span-4" error={e.title?.message} {...register('title')} />
      <SubjectField form={form} lookups={lookups} className="sm:col-span-2" />
      <Input label="Language" error={e.language?.message} {...register('language')} />
      {showDifficulty ? (
        <Select label="Difficulty" {...register('difficulty')}>
          <option>Easy</option>
          <option>Medium</option>
          <option>Hard</option>
        </Select>
      ) : <div />}
      <Input label="Marks per question" type="number" step="0.25" min={0.25} error={e.marksPerQuestion?.message} {...register('marksPerQuestion', { valueAsNumber: true })} />
      <Input label="Negative marking" hint="Marks deducted per wrong answer (0 = off)" type="number" step="0.25" min={0} error={e.negativeMarking?.message} {...register('negativeMarking', { valueAsNumber: true })} />
      <Input
        label="Time limit (minutes)"
        hint="Leave empty for no limit"
        type="number"
        min={1}
        error={e.durationMinutes?.message}
        {...register('durationMinutes', { setValueAs: (v) => (v === '' || v === null || Number.isNaN(Number(v)) ? null : Number(v)) })}
      />
      <Input label="Maximum attempts" type="number" min={1} max={20} error={e.maxAttempts?.message} {...register('maxAttempts', { valueAsNumber: true })} />
      <Select label="Question display" className="sm:col-span-2" {...register('displayMode')}>
        <option value="one">One question at a time</option>
        <option value="list">All questions on one page</option>
      </Select>
      <div className="space-y-3 sm:col-span-2 lg:col-span-2">
        <Checkbox label="Immediate feedback" description="Students check each answer and see the result straight away. Checked answers can’t be changed." {...register('immediateFeedback')} />
        <Checkbox
          label="Show correct answers"
          description={immediate ? 'Reveal the correct option and explanation for wrong answers.' : 'Reveal correct options and explanations after submission.'}
          {...register('showCorrectAnswers')}
        />
      </div>
    </div>
  );
}

export const DEFAULT_SETTINGS: QuizSettingsValues = {
  title: '',
  subjectId: undefined,
  subjectName: '',
  language: 'English',
  difficulty: 'Medium',
  marksPerQuestion: 1,
  negativeMarking: 0,
  durationMinutes: null,
  maxAttempts: 1,
  immediateFeedback: false,
  showCorrectAnswers: true,
  displayMode: 'one',
};
