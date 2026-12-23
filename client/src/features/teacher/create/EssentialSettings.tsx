import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { useController, type UseFormReturn } from 'react-hook-form';
import { CalendarClock, ChevronDown, Hourglass, Repeat, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Input } from '@/components/ui';
import type { QuizSettingsValues, TeacherLookups } from '../api';
import { ATTEMPT_PRESETS, MAX_ATTEMPTS, MAX_DURATION, TIME_PRESETS, deadlineProblem } from './helpers';

/*
 * The only settings the composer shows, as one slim bar: the deadline, the time to solve, the
 * maximum attempts and the class. All have a default or can wait, so none needs filling in. The
 * time limit and attempts are quiz settings; the deadline and class are carried into the Assign
 * dialog, where the teacher confirms them. The server enforces all of them.
 */

const FIELD = 't-field h-9 w-full min-w-0 appearance-none truncate bg-transparent text-[14.5px] font-semibold text-ink';

function Cell({ icon: Icon, label, htmlFor, className, children }: { icon: LucideIcon; label: string; htmlFor?: string; className?: string; children: ReactNode }) {
  const text = 'flex items-center gap-1.5 text-[12px] font-medium text-ink-muted';
  const inner = (
    <>
      <Icon className="t-cell-icon h-3.5 w-3.5 shrink-0" aria-hidden />
      {label}
    </>
  );
  return (
    <div className={clsx('t-cell min-w-0 px-4 pb-2 pt-3', className)}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className={text}>
          {inner}
        </label>
      ) : (
        <p className={text}>{inner}</p>
      )}
      {children}
    </div>
  );
}

function Picker({ children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative block">
      <select className={clsx(FIELD, 'cursor-pointer pr-6')} {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-0 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
    </span>
  );
}

export interface Deadline {
  date: string;
  time: string;
}

export function EssentialSettings({
  form,
  deadline,
  onDeadline,
  classes,
  classId,
  onClass,
}: {
  form: UseFormReturn<QuizSettingsValues>;
  deadline: Deadline;
  onDeadline: (d: Deadline) => void;
  classes: TeacherLookups['classes'];
  classId: string;
  onClass: (id: string) => void;
}) {
  const duration = useController({ name: 'durationMinutes', control: form.control });
  const attempts = useController({ name: 'maxAttempts', control: form.control });
  const opts = { shouldDirty: true, shouldValidate: form.formState.isSubmitted } as const;

  const d = duration.field.value ?? null;
  const [customTime, setCustomTime] = useState(false);
  const timeIsCustom = customTime || (d !== null && !(TIME_PRESETS as readonly number[]).includes(d));
  const a = attempts.field.value;
  const [customAttempts, setCustomAttempts] = useState(false);
  const attemptsIsCustom = customAttempts || !(ATTEMPT_PRESETS as readonly number[]).includes(a);

  const problem = deadlineProblem(deadline.date, deadline.time);
  const withClass = classes.length > 0;

  return (
    <section aria-labelledby="essentials-heading">
      <h2 id="essentials-heading" className="sr-only">
        Quiz settings
      </h2>
      <div className={clsx('t-essentials grid gap-px overflow-hidden rounded-2xl sm:grid-cols-2', withClass ? 'xl:grid-cols-[1.75fr_1fr_1fr_1.25fr]' : 'xl:grid-cols-[1.6fr_1fr_1fr]')}>
        <Cell icon={CalendarClock} label="Deadline" htmlFor="quiz-deadline-date" className={withClass ? undefined : 'sm:col-span-2 xl:col-span-1'}>
          <div className="flex items-center gap-2">
            <input
              id="quiz-deadline-date"
              type="date"
              aria-label="Deadline date"
              className={clsx(FIELD, 'flex-[1.35]')}
              value={deadline.date}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'quiz-deadline-problem' : undefined}
              onChange={(e) => onDeadline({ ...deadline, date: e.target.value })}
            />
            <input
              id="quiz-deadline-time"
              type="time"
              aria-label="Deadline time"
              className={clsx(FIELD, 'flex-1')}
              value={deadline.time}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'quiz-deadline-problem' : undefined}
              onChange={(e) => onDeadline({ ...deadline, time: e.target.value })}
            />
          </div>
          {problem && (
            <p id="quiz-deadline-problem" className="pb-1 text-[12px] text-danger" role="alert">
              {problem}
            </p>
          )}
        </Cell>

        <Cell icon={Hourglass} label="Time to solve" htmlFor="quiz-time">
          <Picker
            id="quiz-time"
            value={timeIsCustom ? 'custom' : d === null ? 'none' : String(d)}
            onChange={(e) => {
              const v = e.target.value;
              setCustomTime(v === 'custom');
              if (v === 'custom') form.setValue('durationMinutes', d ?? 20, opts);
              else form.setValue('durationMinutes', v === 'none' ? null : Number(v), opts);
            }}
          >
            <option value="none">No time limit</option>
            {TIME_PRESETS.map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
            <option value="custom">Custom…</option>
          </Picker>
          {timeIsCustom && (
            <Input
              className="mb-2 mt-1"
              label="Minutes"
              id="quiz-time-custom"
              type="number"
              min={1}
              max={MAX_DURATION}
              ref={duration.field.ref}
              value={d ?? ''}
              onBlur={duration.field.onBlur}
              onChange={(e) => duration.field.onChange(e.target.value === '' || Number.isNaN(Number(e.target.value)) ? null : Number(e.target.value))}
              error={duration.fieldState.error?.message}
            />
          )}
        </Cell>

        <Cell icon={Repeat} label="Maximum attempts" htmlFor="quiz-attempts">
          <Picker
            id="quiz-attempts"
            value={attemptsIsCustom ? 'custom' : String(a)}
            onChange={(e) => {
              const v = e.target.value;
              setCustomAttempts(v === 'custom');
              if (v === 'custom') form.setValue('maxAttempts', (ATTEMPT_PRESETS as readonly number[]).includes(a) ? 4 : a, opts);
              else form.setValue('maxAttempts', Number(v), opts);
            }}
          >
            {ATTEMPT_PRESETS.map((n) => (
              <option key={n} value={n}>
                {n} attempt{n === 1 ? '' : 's'}
              </option>
            ))}
            <option value="custom">Custom (up to {MAX_ATTEMPTS})…</option>
          </Picker>
          {attemptsIsCustom && (
            <Input
              className="mb-2 mt-1"
              label="Attempts"
              id="quiz-attempts-custom"
              type="number"
              min={1}
              max={MAX_ATTEMPTS}
              ref={attempts.field.ref}
              value={Number.isFinite(a) ? a : ''}
              onBlur={attempts.field.onBlur}
              onChange={(e) => attempts.field.onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
              error={attempts.fieldState.error?.message}
            />
          )}
        </Cell>

        {classes.length === 1 && (
          <Cell icon={Users} label="Class">
            <p className="flex h-9 items-center text-[14.5px] font-semibold text-ink">
              <span className="truncate" aria-hidden title={classes[0].name}>
                {classes[0].name}
              </span>
              <span className="sr-only">Will be assigned to {classes[0].name}, your only class.</span>
            </p>
          </Cell>
        )}
        {classes.length > 1 && (
          <Cell icon={Users} label="Class" htmlFor="quiz-class">
            <Picker id="quiz-class" value={classId} onChange={(e) => onClass(e.target.value)}>
              <option value="">Choose later</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.studentCount} student{c.studentCount === 1 ? '' : 's'}
                </option>
              ))}
            </Picker>
          </Cell>
        )}
      </div>
    </section>
  );
}
