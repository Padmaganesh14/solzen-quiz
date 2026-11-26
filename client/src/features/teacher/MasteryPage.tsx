import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, GraduationCap, Sparkles, Target } from 'lucide-react';
import type { ClassMasteryRow, MisconceptionRow, Recommendation } from '@portal/shared';
import { Badge, Card, DataTable, EmptyState, ErrorState, PageHeader, Select, Skeleton, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useTeacherLookups } from './api';

interface ClassMastery {
  className: string;
  topics: ClassMasteryRow[];
  students: Array<{ studentId: string; fullName: string; assessedTopics: number; weakTopics: string[] }>;
}

const masteryTone = (v: number) => (v < 60 ? 'bg-danger/70' : v >= 80 ? 'bg-success' : 'bg-gold');

function ClassView({ classId }: { classId: string }) {
  const m = useQuery({ queryKey: ['teacher', 'mastery', classId], queryFn: () => api.get<ClassMastery>(`/teacher/classes/${classId}/mastery`) });
  const mis = useQuery({ queryKey: ['teacher', 'misconceptions', classId], queryFn: () => api.get<{ items: MisconceptionRow[] }>('/teacher/analytics/misconceptions', { classId }) });
  const rec = useQuery({ queryKey: ['teacher', 'recommendations', classId], queryFn: () => api.get<Recommendation>(`/teacher/classes/${classId}/recommendations`), staleTime: 10 * 60_000 });

  const topicCols: Column<ClassMasteryRow>[] = [
    { key: 't', header: 'Topic', cell: (r) => <div><p className="font-medium">{r.topic}</p><p className="text-[12px] text-ink-muted">{r.subjectName}</p></div> },
    {
      key: 'm',
      header: 'Average mastery',
      cell: (r) => (
        <div className="flex w-[170px] items-center gap-2">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-line/70" aria-hidden><div className={clsx('h-full rounded-full', masteryTone(r.averageMastery))} style={{ width: `${Math.max(2, r.averageMastery)}%` }} /></div>
          <span className="w-10 text-right tabular-nums">{Math.round(r.averageMastery)}%</span>
        </div>
      ),
    },
    { key: 'w', header: 'Below threshold', cell: (r) => <span className={clsx('tabular-nums', r.weakStudents && 'text-danger')}>{r.weakStudents} of {r.students}</span> },
  ];
  const misCols: Column<MisconceptionRow>[] = [
    { key: 'tag', header: 'Misconception', cell: (r) => <div><p className="font-medium">{r.tag}</p><p className="text-[12px] text-ink-muted">e.g. “{r.example}”</p></div> },
    { key: 'topic', header: 'Topic', cell: (r) => <span>{r.topic} <span className="text-ink-muted">· {r.subjectName}</span></span>, hideOnMobile: true },
    { key: 'n', header: 'Chosen', cell: (r) => <span className="tabular-nums">{r.count}× by {r.students} student{r.students === 1 ? '' : 's'}</span> },
  ];
  const studentCols: Column<ClassMastery['students'][number]>[] = [
    { key: 'n', header: 'Student', cell: (r) => <span className="font-medium">{r.fullName}</span> },
    { key: 'a', header: 'Topics assessed', cell: (r) => r.assessedTopics, hideOnMobile: true },
    { key: 'w', header: 'Weak topics', cell: (r) => (r.weakTopics.length ? <div className="flex flex-wrap gap-1">{r.weakTopics.map((t) => <Badge key={t} tone="danger">{t}</Badge>)}</div> : <span className="text-ink-muted">—</span>) },
  ];

  return (
    <div className="space-y-4">
      <section aria-label="Suggestion for this class" className="surface p-5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-gold-600" aria-hidden />
          <h2 className="text-[15px] font-semibold">What to work on next</h2>
          {rec.data && <Badge className="ml-auto">{rec.data.source === 'ai' ? 'AI suggestion' : 'Suggestion'}</Badge>}
        </div>
        {rec.isLoading ? <Skeleton className="mt-3 h-10" /> : <p className="mt-2 text-[14px] leading-relaxed text-ink-soft">{rec.data?.text ?? 'Suggestions are unavailable right now.'}</p>}
        <p className="mt-2 text-[12px] text-ink-muted">Built from class averages and misconception counts only; no student names are shared with the AI.</p>
      </section>
      <div className="grid items-start gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <Card title={<span className="inline-flex items-center gap-2"><Target className="h-4 w-4 text-forest" aria-hidden /> Topic mastery</span>} description="Class average over students with at least three graded answers on the topic. Weakest first.">
          <DataTable columns={topicCols} rows={m.data?.topics} loading={m.isLoading} error={m.error ? errorMessage(m.error) : null} rowKey={(r) => `${r.subjectName}:${r.topic}`} empty={<EmptyState icon={Target} title="No graded work yet" description="Mastery appears once students submit assigned quizzes." />} />
        </Card>
        <Card title={<span className="inline-flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-gold-600" aria-hidden /> Common misconceptions</span>} description="Wrong options students chose most often, grouped by the misconception they represent.">
          <DataTable columns={misCols} rows={mis.data?.items} loading={mis.isLoading} error={mis.error ? errorMessage(mis.error) : null} rowKey={(r) => `${r.topic}:${r.tag}`} empty={<EmptyState icon={AlertTriangle} title="No misconceptions recorded" description="AI-generated questions tag each wrong option; you can also add tags in the quiz editor." />} />
        </Card>
      </div>
      <Card title={<span className="inline-flex items-center gap-2"><GraduationCap className="h-4 w-4 text-forest" aria-hidden /> Students</span>}>
        <DataTable columns={studentCols} rows={m.data?.students} loading={m.isLoading} error={m.error ? errorMessage(m.error) : null} rowKey={(r) => r.studentId} empty={<EmptyState icon={GraduationCap} title="No students in this class" />} />
      </Card>
    </div>
  );
}

export function MasteryPage() {
  const lookups = useTeacherLookups();
  const [classId, setClassId] = useState('');
  const classes = lookups.data?.classes ?? [];
  const selected = classId || classes[0]?.id || '';
  return (
    <>
      <PageHeader
        title="Mastery"
        description="Academic topic mastery from graded quizzes, and the misconceptions behind wrong answers."
        actions={classes.length > 1 ? (
          <Select aria-label="Class" value={selected} onChange={(e) => setClassId(e.target.value)} className="w-[220px]">
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        ) : undefined}
      />
      {lookups.isLoading ? <Skeleton className="h-64" /> : lookups.error ? <ErrorState message={errorMessage(lookups.error)} onRetry={() => lookups.refetch()} /> : !selected ? <EmptyState icon={Target} title="No classes yet" /> : <ClassView key={selected} classId={selected} />}
    </>
  );
}
