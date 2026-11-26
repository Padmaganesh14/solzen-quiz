import clsx from 'clsx';
import type { MasteryLevel, MasteryRow } from '@portal/shared';
import { Badge, type Tone } from '@/components/ui';

const LEVEL: Record<MasteryLevel, { label: string; tone: Tone }> = {
  not_started: { label: 'Not enough data', tone: 'neutral' },
  weak: { label: 'Needs work', tone: 'danger' },
  developing: { label: 'Developing', tone: 'gold' },
  mastered: { label: 'Mastered', tone: 'success' },
};

export function MasteryBadge({ level }: { level: MasteryLevel }) {
  return <Badge tone={LEVEL[level].tone}>{LEVEL[level].label}</Badge>;
}

/** Topic mastery list (academic mastery from graded quizzes). Used in student, teacher and institution views. */
export function MasteryList({ rows, empty = 'Complete assigned quizzes to see your topic mastery.' }: { rows: MasteryRow[]; empty?: string }) {
  if (!rows.length) return <p className="text-[14px] text-ink-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={`${r.subjectName}:${r.topic}`} className="flex flex-wrap items-center gap-3 py-2.5">
          <div className="min-w-[160px] flex-1">
            <p className="text-[14px] font-medium">{r.topic}</p>
            <p className="text-[12px] text-ink-muted">{r.subjectName} · {r.correct}/{r.answered} correct</p>
          </div>
          <div className="flex w-[200px] items-center gap-2">
            <div role="progressbar" aria-label={`${r.topic} mastery`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(r.mastery)} className="h-2 flex-1 overflow-hidden rounded-full bg-line/70">
              <div className={clsx('h-full rounded-full', r.level === 'weak' ? 'bg-danger/70' : r.level === 'mastered' ? 'bg-success' : 'bg-gold')} style={{ width: `${Math.max(2, r.mastery)}%` }} />
            </div>
            <span className="w-10 text-right text-[12.5px] tabular-nums text-ink-soft">{Math.round(r.mastery)}%</span>
          </div>
          <MasteryBadge level={r.level} />
        </li>
      ))}
    </ul>
  );
}

