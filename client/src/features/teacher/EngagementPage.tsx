import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Flame, Lightbulb, Search, Users } from 'lucide-react';
import type { EngagementRow } from '@portal/shared';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Input, Notice, PageHeader, Select, Skeleton, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDate, num } from '@/lib/format';
import { useTeacherLookups } from './api';

interface TeacherProblem {
  id: string;
  day: string;
  pickedBy: 'auto' | 'teacher';
  quizVersionId: string;
  qid: string;
  subjectName?: string;
  topic?: string;
  difficulty?: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
  explanation: string;
}
interface Candidate { quizVersionId: string; qid: string; question: string; topic: string; difficulty: string; subjectName: string }
interface DailyProblemResponse {
  enabled: boolean;
  day: string;
  today: string;
  className?: string;
  problem: TeacherProblem | null;
  editable: boolean;
  responses: { answered: number; correct: number };
  candidates: Candidate[];
}

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function DailyProblemManager({ classId }: { classId: string }) {
  const qc = useQueryClient();
  const [date, setDate] = useState('');
  const [search, setSearch] = useState('');
  const term = useDebounced(search);
  const q = useQuery({
    queryKey: ['teacher', 'daily-problem', classId, date, term],
    queryFn: () => api.get<DailyProblemResponse>(`/teacher/classes/${classId}/daily-problem`, { date: date || undefined, search: term || undefined }),
  });
  const set = useMutation({
    mutationFn: (c: Candidate) => api.put(`/teacher/classes/${classId}/daily-problem${date ? `?date=${date}` : ''}`, { quizVersionId: c.quizVersionId, qid: c.qid }),
    onSuccess: () => {
      toast.success('Problem of the Day updated');
      qc.invalidateQueries({ queryKey: ['teacher', 'daily-problem', classId] });
    },
    onError: (e) => toast.error(errorMessage(e, 'Could not set the problem')),
  });
  const d = q.data;
  const p = d?.problem;
  const day = date || d?.today || '';

  return (
    <Card
      title={<span className="inline-flex items-center gap-2"><Lightbulb className="h-4 w-4 text-gold-600" aria-hidden /> Problem of the Day</span>}
      description="Picked automatically each day from your institution’s published questions for this class’s subjects, with no repeats for 30 days. You can choose it yourself for today or a future day."
      action={<Input type="date" aria-label="Day" value={day} min={d?.today} onChange={(e) => setDate(e.target.value)} className="w-[170px]" />}
    >
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.error ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !d?.enabled ? (
        <Notice tone="forest">Gamification is turned off for your institution.</Notice>
      ) : (
        <div className="space-y-5">
          {p ? (
            <div className="rounded-lg border border-line p-4">
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <Badge tone={p.pickedBy === 'auto' ? 'neutral' : 'gold'}>{p.pickedBy === 'auto' ? 'Picked automatically' : 'Chosen by a teacher'}</Badge>
                {p.subjectName && <Badge tone="forest">{p.subjectName}</Badge>}
                {p.topic && <Badge>{p.topic}</Badge>}
                {p.difficulty && <Badge>{p.difficulty}</Badge>}
                <span className="ml-auto text-[12.5px] text-ink-muted">{formatDate(`${p.day}T12:00:00`)}</span>
              </div>
              <p className="font-medium">{p.question}</p>
              <ul className="mt-2 space-y-1 text-[14px]">
                {p.options.map((o) => (
                  <li key={o.id} className={o.id === p.correctOptionId ? 'font-medium text-success' : 'text-ink-soft'}>
                    {o.id}. {o.text} {o.id === p.correctOptionId && <CheckCircle2 className="inline h-3.5 w-3.5" aria-label="Correct answer" />}
                  </li>
                ))}
              </ul>
              {d.day <= d.today && (
                <p className="mt-3 text-[13px] text-ink-muted">
                  {d.responses.answered} answered · {d.responses.correct} correct
                </p>
              )}
            </div>
          ) : (
            <EmptyState
              icon={Lightbulb}
              title={d.day > d.today ? 'Not chosen yet' : 'No question available'}
              description={d.day > d.today ? 'A question will be picked automatically on the day unless you choose one below.' : 'Publish a quiz for one of this class’s subjects to enable the Problem of the Day.'}
            />
          )}

          {d.day >= d.today &&
            (d.editable ? (
              <div>
                <Input label="Choose a different question" leading={<Search className="h-4 w-4" />} placeholder="Search published questions" value={search} onChange={(e) => setSearch(e.target.value)} />
                {d.candidates.length === 0 ? (
                  <p className="mt-3 text-[13.5px] text-ink-muted">No published questions match.</p>
                ) : (
                  <ul className="mt-3 max-h-[320px] divide-y divide-line overflow-y-auto rounded-lg border border-line">
                    {d.candidates.map((c) => {
                      const current = p && p.quizVersionId === c.quizVersionId && p.qid === c.qid;
                      return (
                        <li key={`${c.quizVersionId}:${c.qid}`} className="flex items-start gap-3 px-3 py-2.5">
                          <div className="min-w-0 flex-1">
                            <p className="text-[13.5px]">{c.question}</p>
                            <p className="text-[12px] text-ink-muted">{c.subjectName} · {c.topic} · {c.difficulty}</p>
                          </div>
                          {current ? <Badge tone="success">Selected</Badge> : <Button size="sm" variant="secondary" loading={set.isPending && set.variables === c} onClick={() => set.mutate(c)}>Use</Button>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : (
              <Notice tone="forest">Students have already answered this problem, so it can no longer be changed.</Notice>
            ))}
        </div>
      )}
    </Card>
  );
}

function EngagementTable({ classId }: { classId: string }) {
  const q = useQuery({ queryKey: ['teacher', 'engagement', classId], queryFn: () => api.get<{ enabled: boolean; className: string; today: string; rows: EngagementRow[] }>(`/teacher/classes/${classId}/engagement`) });
  const columns: Column<EngagementRow>[] = [
    { key: 'name', header: 'Student', cell: (r) => <span className="font-medium">{r.fullName}</span> },
    { key: 'd7', header: 'Active days (7)', cell: (r) => <span className="tabular-nums">{r.activeDays7}/7</span> },
    { key: 'd30', header: 'Active days (30)', cell: (r) => <span className="tabular-nums">{r.activeDays30}</span>, hideOnMobile: true },
    { key: 'streak', header: 'Streak', cell: (r) => <span className="inline-flex items-center gap-1 tabular-nums"><Flame className={r.currentStreak ? 'h-4 w-4 text-gold-600' : 'h-4 w-4 text-ink-muted'} aria-hidden /> {r.currentStreak} <span className="text-ink-muted">(best {r.bestStreak})</span></span> },
    { key: 'weeks', header: 'Weekly habit', cell: (r) => (r.weeklyStreak ? `${r.weeklyStreak} wk` : '—'), hideOnMobile: true },
    { key: 'xp', header: 'XP this week', cell: (r) => <span className="tabular-nums">{num(r.weeklyXp)}</span> },
    { key: 'level', header: 'Level', cell: (r) => r.level, hideOnMobile: true },
  ];
  return (
    <Card title={<span className="inline-flex items-center gap-2"><Users className="h-4 w-4 text-forest" aria-hidden /> Class engagement</span>} description="Practice effort and consistency only. This is not a measure of performance; use Analytics for results.">
      {q.data && !q.data.enabled ? (
        <Notice tone="forest">Gamification is turned off for your institution.</Notice>
      ) : (
        <DataTable columns={columns} rows={q.data?.rows} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} onRetry={() => q.refetch()} rowKey={(r) => r.studentId} empty={<EmptyState icon={Users} title="No students in this class" />} />
      )}
    </Card>
  );
}

export function EngagementPage() {
  const lookups = useTeacherLookups();
  const [classId, setClassId] = useState('');
  const classes = lookups.data?.classes ?? [];
  const selected = classId || classes[0]?.id || '';
  return (
    <div className="space-y-6">
      <PageHeader
        title="Engagement"
        description="Problem of the Day and how regularly your students practise."
        actions={
          classes.length > 1 ? (
            <Select aria-label="Class" value={selected} onChange={(e) => setClassId(e.target.value)} className="w-[220px]">
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          ) : undefined
        }
      />
      {lookups.isLoading ? (
        <Skeleton className="h-64" />
      ) : lookups.error ? (
        <ErrorState message={errorMessage(lookups.error)} onRetry={() => lookups.refetch()} />
      ) : !selected ? (
        <EmptyState icon={Users} title="No classes yet" description="Your institution hasn’t assigned you to a class." />
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-2 [&>*]:min-w-0">
          <DailyProblemManager key={`dp-${selected}`} classId={selected} />
          <EngagementTable key={`en-${selected}`} classId={selected} />
        </div>
      )}
    </div>
  );
}
