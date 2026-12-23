import { useEffect, useState } from 'react';
import { Link, useBlocker, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { CalendarCheck, Plus, Save, Send } from 'lucide-react';
import { numericText } from '@portal/shared';
import { quizSettingsSchema, type AnswerCheckView } from '@portal/shared';
import { Badge, Button, Card, ConfirmDialog, ErrorState, Input, Modal, MultiSelect, Notice, PageHeader, Select, Skeleton, StatusBadge } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { formatDateTime, toLocalInput } from '@/lib/format';
import { useTeacherLookups, type EditableQuestion, type QuizDetail, type QuizSettingsValues } from './api';
import { blankNumericQuestion, blankQuestion, QuestionEditor, questionProblems } from './QuestionEditor';
import { QuizSettingsFields } from './QuizSettingsFields';
import { clearPlan, loadPlan } from './create/helpers';

export function AssignModal({ quizId, title, open, onClose }: { quizId: string; title: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const lookups = useTeacherLookups();
  const [classId, setClassId] = useState('');
  const [mode, setMode] = useState<'class' | 'selected'>('class');
  const [selected, setSelected] = useState<string[]>([]);
  const [startAt, setStartAt] = useState(toLocalInput(new Date()));
  const [dueAt, setDueAt] = useState(toLocalInput(new Date(Date.now() + 7 * 86400_000)));
  // What the teacher chose while creating the quiz. It only fills in the form; nothing is assigned until they confirm.
  const [prefilled, setPrefilled] = useState<{ classId: string | null; dueAt: string | null } | null>(null);
  const students = useQuery({
    queryKey: ['teacher', 'students', classId],
    queryFn: () => api.get<{ items: Array<{ id: string; fullName: string; username: string; status: string }> }>('/teacher/students', { classId }),
    enabled: Boolean(classId) && mode === 'selected',
  });
  // Classes are set up by the institution, possibly after this page loaded: always fetch fresh ones on open.
  const refetchLookups = lookups.refetch;
  useEffect(() => {
    if (!open) return;
    const plan = loadPlan(quizId);
    setPrefilled(plan);
    setClassId(plan?.classId ?? '');
    if (plan?.dueAt) setDueAt(toLocalInput(new Date(plan.dueAt)));
    setMode('class');
    setSelected([]);
    void refetchLookups();
  }, [open, quizId, refetchLookups]);
  const assign = useMutation({
    mutationFn: () => api.post<{ id: string; assigned: number; skipped: number }>(`/teacher/quizzes/${quizId}/assign`, { classId, studentIds: mode === 'selected' ? selected : undefined, startAt: new Date(startAt).toISOString(), dueAt: new Date(dueAt).toISOString() }),
    onSuccess: (r) => {
      const n = (k: number) => `${k} student${k === 1 ? '' : 's'}`;
      toast.success(`Quiz assigned to ${n(r.assigned)}. They have been notified.${r.skipped ? ` ${n(r.skipped)} already had it open and ${r.skipped === 1 ? 'was' : 'were'} skipped.` : ''}`);
      clearPlan(quizId);
      qc.invalidateQueries({ queryKey: ['teacher'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const classes = lookups.data?.classes ?? [];
  const chosen = classes.find((c) => c.id === classId);
  const noClasses = lookups.isSuccess && classes.length === 0;
  const fromPlan = [prefilled?.classId && prefilled.classId === chosen?.id && 'class', prefilled?.dueAt && 'deadline'].filter(Boolean).join(' and ');
  const invalid = !chosen || (mode === 'selected' && !selected.length) || new Date(dueAt) <= new Date(startAt) || chosen?.studentCount === 0;
  return (
    <Modal open={open} onClose={onClose} title="Assign quiz" description={title} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={assign.isPending} disabled={invalid} onClick={() => assign.mutate()}>Assign</Button></>}>
      <div className="space-y-4">
        {lookups.isError && (
          <Notice tone="danger" title="Couldn’t load your classes">
            {errorMessage(lookups.error)} <button type="button" className="font-medium underline" onClick={() => void lookups.refetch()}>Try again</button>
          </Notice>
        )}
        {noClasses && (
          <Notice tone="warning" title="You aren’t assigned to any classes yet">
            Quizzes are assigned to classes. Ask your institution administrator to add you as a teacher of a class (Institution → Classes) and enrol its students, then open this dialog again.
          </Notice>
        )}
        {fromPlan && <p className="text-[13px] text-ink-muted">The {fromPlan} you chose when creating this quiz {fromPlan.includes(' and ') ? 'are' : 'is'} filled in. Check before assigning.</p>}
        <Select label="Class" value={chosen ? classId : ''} disabled={!classes.length} onChange={(e) => { setClassId(e.target.value); setSelected([]); }} error={chosen?.studentCount === 0 ? 'This class has no students enrolled yet' : undefined}>
          <option value="">{lookups.isLoading ? 'Loading classes…' : noClasses ? 'No classes available' : 'Choose a class'}</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.studentCount} student{c.studentCount === 1 ? '' : 's'})</option>)}
        </Select>
        <div className="flex gap-5 text-[14px]">
          <label className="flex items-center gap-2"><input type="radio" className="accent-forest" checked={mode === 'class'} onChange={() => setMode('class')} /> Whole class</label>
          <label className="flex items-center gap-2"><input type="radio" className="accent-forest" checked={mode === 'selected'} onChange={() => setMode('selected')} /> Selected students</label>
        </div>
        {mode === 'selected' && classId && (
          <MultiSelect label="Students" options={(students.data?.items ?? []).filter((s) => s.status === 'active').map((s) => ({ id: s.id, name: s.fullName, detail: s.username }))} value={selected} onChange={setSelected} emptyText={students.isLoading ? 'Loading…' : 'No active students in this class'} />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Opens" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
          <Input label="Due" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} error={new Date(dueAt) <= new Date(startAt) ? 'Due date must be after the opening time' : undefined} />
        </div>
      </div>
    </Modal>
  );
}

export function QuizEditorPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const lookups = useTeacherLookups();
  const q = useQuery({ queryKey: ['teacher', 'quiz', id], queryFn: () => api.get<{ quiz: QuizDetail }>(`/teacher/quizzes/${id}`) });
  const form = useForm<QuizSettingsValues>({ resolver: zodResolver(quizSettingsSchema) as never });
  const [questions, setQuestions] = useState<EditableQuestion[]>([]);
  const [dirtyQuestions, setDirtyQuestions] = useState(false);
  const [regenerating, setRegenerating] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const quiz = q.data?.quiz;
  // A separate query: refreshing it while checks run never resets the form.
  const checks = useQuery({
    queryKey: ['teacher', 'quiz', id, 'answer-checks'],
    queryFn: () => api.get<{ items: AnswerCheckView[] }>(`/teacher/quizzes/${id}/answer-checks`),
    refetchInterval: (query) => (query.state.data?.items.some((c) => c.status === 'checking') ? 2000 : false),
  });
  const confirmAnswer = useMutation({
    mutationFn: (x: EditableQuestion) => api.post(`/teacher/quizzes/${id}/questions/${x.qid}/confirm-answer`, { correctOptionId: x.correctOptionId, ...(x.numeric ? { numericAnswer: numericText(x.numeric) } : {}) }),
    onSuccess: () => checks.refetch(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  /** The stored check describes the saved question, so it is hidden once the question is edited. */
  const checkFor = (x: EditableQuestion) => (quiz?.questions.includes(x) ? checks.data?.items.find((c) => c.qid === x.qid) : undefined);

  useEffect(() => {
    if (!quiz) return;
    const { title, subjectId, subjectName, language, difficulty, marksPerQuestion, negativeMarking, durationMinutes, maxAttempts, immediateFeedback, showCorrectAnswers, displayMode, shuffleQuestions, passingPercentage, navigationPolicy, requireFullscreen, violationPolicy, violationLimit, recoveryPolicy } = quiz;
    form.reset({ title, subjectId, subjectName, language, difficulty, marksPerQuestion, negativeMarking, durationMinutes, maxAttempts, immediateFeedback, showCorrectAnswers, displayMode, shuffleQuestions, passingPercentage, navigationPolicy, requireFullscreen, violationPolicy, violationLimit, recoveryPolicy });
    setQuestions(quiz.questions);
    setDirtyQuestions(false);
  }, [quiz, form]);

  const dirty = dirtyQuestions || form.formState.isDirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = (next: EditableQuestion[]) => { setQuestions(next); setDirtyQuestions(true); };
  const problems = questions.reduce((n, x) => n + (questionProblems(x).length ? 1 : 0), 0);

  const save = useMutation({
    mutationFn: (settings: QuizSettingsValues) => api.patch<{ quiz: QuizDetail }>(`/teacher/quizzes/${id}`, { settings, questions }),
    onSuccess: () => { toast.success('Saved'); setDirtyQuestions(false); qc.invalidateQueries({ queryKey: ['teacher', 'quiz', id] }); qc.invalidateQueries({ queryKey: ['teacher', 'quizzes'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const publish = useMutation({
    mutationFn: () => api.post<{ version: number }>(`/teacher/quizzes/${id}/publish`, { confirm: true }),
    onSuccess: (r) => { toast.success(`Published version ${r.version}`); setPublishOpen(false); qc.invalidateQueries({ queryKey: ['teacher'] }); },
    onError: (e) => {
      toast.error(errorMessage(e));
      setPublishOpen(false);
      if (e instanceof ApiError && e.code === 'ANSWER_CHECK_REQUIRED') void checks.refetch();
    },
  });
  const regenerate = async (qid: string) => {
    if (dirty) return toast.message('Save your changes before regenerating a question');
    setRegenerating(qid);
    try {
      const r = await api.post<{ question: EditableQuestion }>(`/teacher/quizzes/${id}/questions/${qid}/regenerate`);
      update(questions.map((x) => (x.qid === qid ? { ...r.question, qid } : x)));
      toast.success('New question generated. Review it, then save.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRegenerating(null);
    }
  };

  if (q.error) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!quiz) return <Skeleton className="h-96" />;
  const readOnly = quiz.status === 'archived';
  const mostlyTrueFalse = questions.filter((x) => !x.numeric && x.options.length === 2).length * 2 > questions.length;
  const canAssign = quiz.status === 'published' && !quiz.hasUnpublishedChanges && !dirty;

  return (
    <>
      <PageHeader
        eyebrow={quiz.source?.summary ? `Source: ${quiz.source.summary}` : undefined}
        title={quiz.title}
        description={`${questions.length} questions · ${quiz.subjectName}`}
        actions={
          <>
            <Button variant="secondary" icon={Save} loading={save.isPending} disabled={readOnly || !dirty || problems > 0} onClick={form.handleSubmit((s) => save.mutate(s))}>Save</Button>
            <Button variant="secondary" icon={Send} disabled={readOnly || dirty || !questions.length || (quiz.status === 'published' && !quiz.hasUnpublishedChanges)} onClick={() => setPublishOpen(true)}>Publish</Button>
            <Button icon={CalendarCheck} disabled={!canAssign} onClick={() => setAssignOpen(true)}>Assign</Button>
          </>
        }
      />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <StatusBadge status={quiz.status} />
        {quiz.latestVersion > 0 && <Badge>Version {quiz.latestVersion}</Badge>}
        {quiz.status === 'published' && (quiz.hasUnpublishedChanges || dirty) && <Badge tone="warning">Unpublished changes</Badge>}
        {dirty && <Badge tone="gold">Unsaved</Badge>}
        {problems > 0 && <Badge tone="warning">{problems} question{problems === 1 ? '' : 's'} need attention</Badge>}
      </div>
      {quiz.status === 'published' && <div className="mb-5"><Notice tone="forest">Students already assigned keep the version they were given. Publishing changes creates a new version for future assignments.</Notice></div>}

      {mostlyTrueFalse && <div className="mb-5"><Notice tone="warning" title="Mostly true/false">More than half of these questions are true/false, where a guess is right half the time. Add some multiple-choice or number questions for a clearer picture.</Notice></div>}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          {questions.map((question, i) => (
            <QuestionEditor
              key={question.qid ?? `new-${i}`}
              index={i}
              total={questions.length}
              value={question}
              readOnly={readOnly}
              onChange={(next) => update(questions.map((x, j) => (j === i ? next : x)))}
              onRemove={() => update(questions.filter((_, j) => j !== i))}
              onMove={(dir) => {
                const next = [...questions];
                [next[i], next[i + dir]] = [next[i + dir], next[i]];
                update(next);
              }}
              onRegenerate={question.qid && lookups.data?.aiConfigured ? () => regenerate(question.qid!) : undefined}
              regenerating={regenerating === question.qid}
              check={checkFor(question)}
              onConfirmAnswer={() => confirmAnswer.mutate(question)}
              confirming={confirmAnswer.isPending && confirmAnswer.variables?.qid === question.qid}
            />
          ))}
          {!readOnly && (
            <Button variant="secondary" icon={Plus} onClick={() => update([...questions, blankQuestion(questions.find((x) => x.options.length > 2)?.options.length ?? 4, form.getValues('marksPerQuestion') || 1, questions[0]?.topic ?? '')])}>
              Add question
            </Button>
          )}
          {!readOnly && (
            <Button variant="ghost" icon={Plus} className="ml-2" onClick={() => update([...questions, blankNumericQuestion(form.getValues('marksPerQuestion') || 1, questions[0]?.topic ?? '')])}>
              Add number question
            </Button>
          )}
        </div>
        <aside className="space-y-6 xl:sticky xl:top-24 xl:self-start">
          <Card title="Settings">
            <QuizSettingsFields form={form} lookups={lookups.data} showDifficulty={false} totalMarks={questions.reduce((s, x) => s + (Number(x.marks) || 0), 0)} />
          </Card>
          {quiz.assignments.length > 0 && (
            <Card title="Assignments">
              <ul className="space-y-2 text-[13.5px]">
                {quiz.assignments.map((a) => (
                  <li key={a.id}><Link to={`/teacher/analytics?assignment=${a.id}`} className="font-medium text-forest hover:underline">{a.className}</Link><span className="text-ink-muted"> · {a.students} students · due {formatDateTime(a.dueAt)}</span></li>
                ))}
              </ul>
              <Link to={`/teacher/quizzes/${quiz.id}/explanations`} className="mt-3 inline-block text-[13.5px] font-medium text-forest hover:underline">Review explanations</Link>
            </Card>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        onConfirm={() => publish.mutate()}
        loading={publish.isPending}
        title="Publish this quiz?"
        confirmLabel="Publish"
        message={<>You’ve reviewed {questions.length} questions. Publishing creates a fixed version that can be assigned to students. You can keep editing afterwards and publish again.</>}
      />
      <AssignModal quizId={quiz.id} title={quiz.title} open={assignOpen} onClose={() => setAssignOpen(false)} />
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
        tone="danger"
        title="Leave without saving?"
        confirmLabel="Discard changes"
        message="Your unsaved edits to this quiz will be lost."
      />
      {readOnly && <div className="mt-6"><Notice>This quiz is archived. Results remain available in analytics.</Notice></div>}
    </>
  );
}
