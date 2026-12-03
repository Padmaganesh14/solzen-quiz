import { Link } from 'react-router-dom';
import { AccuracyList, ChartCard } from '@/components/charts';
import { Badge, Card, EmptyState, StatCard } from '@/components/ui';
import { formatDate, pct } from '@/lib/format';
import { CheckCircle2, Clock, Target, TrendingUp } from 'lucide-react';
import type { MasteryRow } from '@portal/shared';
import { MasteryList } from './Mastery';

export interface Progress {
  timeline: Array<{ attemptId: string; title: string; subject?: string; date: string; percentage: number; attemptNumber: number }>;
  subjects: Array<{ name: string; accuracy: number; correct: number; total: number }>;
  topics: Array<{ name: string; accuracy: number; correct: number; total: number }>;
  completion: { assigned: number; completed: number; overdue: number; pending: number };
  improvement: Array<{ title: string; first: number; best: number; attempts: number }>;
  average: number | null;
  revisionTopics: string[];
  /** Seconds spent in submitted quizzes (all time / last 7 days). */
  studySeconds?: number;
  studySecondsWeek?: number;
  answers?: { correct: number; incorrect: number; unanswered: number };
  /** Correct ÷ answered, in percent. */
  accuracy?: number | null;
  /** Academic mastery per topic (graded quizzes only). */
  mastery?: MasteryRow[];
}

/** Progress for one student. `resultLink` lets the student open their own results; staff views omit it. */
export function ProgressView({ progress, resultLink }: { progress: Progress; resultLink?: (attemptId: string) => string }) {
  const p = progress;
  const chartData = p.timeline.map((t, i) => ({ label: `${i + 1}`, title: t.title, score: t.percentage, date: t.date }));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Average score" value={pct(p.average)} icon={Target} />
        <StatCard label="Completed" value={`${p.completion.completed}/${p.completion.assigned}`} icon={CheckCircle2} />
        <StatCard label="Pending" value={p.completion.pending} icon={Clock} tone="gold" />
        <StatCard label="Overdue" value={p.completion.overdue} icon={Clock} tone={p.completion.overdue ? 'danger' : 'forest'} />
      </div>

      <ChartCard
        title="Performance over time"
        description="Score on each submitted attempt, oldest first"
        kind="line"
        data={chartData}
        xKey="label"
        series={[{ key: 'score', label: 'Score' }]}
        yUnit="%"
        yMax={100}
        formatX={(v) => {
          const row = chartData[Number(v) - 1];
          return row ? `${row.title} · ${formatDate(row.date)}` : v;
        }}
        emptyText="No submitted quizzes yet"
      />

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Subject accuracy">
          <AccuracyList items={p.subjects.map((s) => ({ name: s.name, accuracy: s.accuracy, detail: `${s.correct}/${s.total}` }))} />
        </Card>
        <Card title="Topic accuracy" description="Weakest topics first">
          <AccuracyList items={p.topics.slice(0, 8).map((s) => ({ name: s.name, accuracy: s.accuracy, detail: `${s.correct}/${s.total}` }))} />
        </Card>
      </div>

      {p.mastery && (
        <Card title="Topic mastery" description="Recent answers count more. Graded quizzes only; practice and XP never change it.">
          <MasteryList rows={p.mastery} empty="No graded quizzes yet." />
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Suggested revision">
          {p.revisionTopics.length ? (
            <div className="flex flex-wrap gap-2">
              {p.revisionTopics.map((t) => (
                <Badge key={t} tone="warning">{t}</Badge>
              ))}
            </div>
          ) : (
            <p className="text-[14px] text-ink-muted">No weak topics identified yet. Topics with at least three graded answers and under 60% mastery appear here.</p>
          )}
        </Card>
        <Card title="Improvement across attempts">
          {p.improvement.length ? (
            <ul className="divide-y divide-line">
              {p.improvement.map((i) => (
                <li key={i.title} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                  <span className="truncate">{i.title}</span>
                  <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-ink-soft">
                    {i.first.toFixed(0)}% → <strong className="text-ink">{i.best.toFixed(0)}%</strong>
                    {i.best > i.first && <TrendingUp className="h-4 w-4 text-success" aria-label="improved" />}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No repeated attempts yet" />
          )}
        </Card>
      </div>

      {resultLink && p.timeline.length > 0 && (
        <Card title="Attempt history">
          <ul className="divide-y divide-line">
            {[...p.timeline].reverse().map((t) => (
              <li key={t.attemptId} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                <div className="min-w-0">
                  <Link to={resultLink(t.attemptId)} className="font-medium text-forest hover:underline">
                    {t.title}
                  </Link>
                  <p className="text-[12.5px] text-ink-muted">
                    {t.subject} · Attempt {t.attemptNumber} · {formatDate(t.date)}
                  </p>
                </div>
                <span className="tabular-nums font-semibold">{t.percentage.toFixed(0)}%</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
