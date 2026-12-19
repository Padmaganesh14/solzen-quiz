import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { MessageSquareText } from 'lucide-react';
import type { FeedbackEditInput, FeedbackReviewItem, FeedbackReviewState, TipType } from '@portal/shared';
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Input, Modal, Notice, PageHeader, Select, Skeleton, Textarea, type Tone } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

const STATE: Record<FeedbackReviewState, { label: string; tone: Tone }> = {
  ready: { label: 'Shown to students', tone: 'success' },
  edited: { label: 'Your school’s version', tone: 'forest' },
  preparing: { label: 'Being prepared', tone: 'neutral' },
  needs_review: { label: 'Needs your review', tone: 'warning' },
  disputed: { label: 'Check the answer', tone: 'danger' },
  hidden: { label: 'Hidden after reports', tone: 'danger' },
};
const WAITING: FeedbackReviewState[] = ['needs_review', 'disputed', 'hidden'];
const TIP_LABEL: Record<TipType, string> = { faster_method: 'Faster method', trap_to_avoid: 'Trap to avoid', self_check: 'Self-check', next_chapter: 'Next chapter', real_life: 'Real life', exam_pattern: 'Exam pattern' };
const LANGUAGE = { en: 'English', ta: 'Tamil' } as const;

/** Explanations students see after a quiz: correct them, or decide on reported ones (requirements v1.0, Sections 5 and 8). */
export function ExplanationsPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<FeedbackReviewItem | null>(null);
  const [discarding, setDiscarding] = useState<FeedbackReviewItem | null>(null);
  const queryKey = ['teacher', 'explanations', id];
  const q = useQuery({ queryKey, queryFn: () => api.get<{ title: string; items: FeedbackReviewItem[] }>(`/teacher/quizzes/${id}/explanations`) });
  const url = (item: FeedbackReviewItem) => `/teacher/quizzes/${id}/explanations/${item.key}`;
  const refresh = () => qc.invalidateQueries({ queryKey });
  const keep = useMutation({
    mutationFn: (item: FeedbackReviewItem) => api.post(`${url(item)}/keep`, {}),
    onSuccess: () => { toast.success('Students can see this explanation again.'); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const discard = useMutation({
    mutationFn: (item: FeedbackReviewItem) => api.del(url(item)),
    onSuccess: () => { toast.success('Your school’s version was removed.'); setDiscarding(null); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.error) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const { items, title } = q.data;
  const waiting = items.filter((i) => WAITING.includes(i.state)).length;

  return (
    <>
      <PageHeader
        eyebrow={title}
        title="Explanations"
        description="What students read after the quiz. Your changes apply only to your school."
        actions={<Link to={`/teacher/quizzes/${id}/edit`} className="text-[14px] font-medium text-forest hover:underline">Back to the quiz</Link>}
      />
      {waiting > 0 && <div className="mb-5"><Notice title={`${waiting} explanation${waiting === 1 ? ' needs' : 's need'} you`}>Until you decide, students see only short feedback for {waiting === 1 ? 'it' : 'them'}.</Notice></div>}
      {!items.length && <EmptyState icon={MessageSquareText} title="No explanations yet" description="They are written when you assign the quiz to a class." />}
      <div className="space-y-4">
        {items.map((item) => (
          <article key={item.key} aria-label={`Question ${item.number}, ${LANGUAGE[item.language]}, Class ${item.band}`}>
            <Card>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATE[item.state].tone}>{STATE[item.state].label}</Badge>
                <Badge>{LANGUAGE[item.language]}</Badge>
                <Badge>Class {item.band}</Badge>
                {item.reports > 0 && <Badge tone="warning">{item.reports} report{item.reports === 1 ? '' : 's'}</Badge>}
              </div>
              <p className="mt-3 font-medium">{item.number}. {item.question}</p>
              <p className="mt-1 text-[14px] text-ink-muted">Answer: {item.options.length > 1 && `${item.correctOptionId}. `}{item.options.find((o) => o.id === item.correctOptionId)?.text}</p>
              {item.state === 'disputed' && <p className="mt-2 text-[14px] text-danger">The AI solved this question differently from your answer key. Check the key first. If the key is wrong, correct the quiz instead.</p>}
              {item.issues.length > 0 && <ul className="mt-2 list-disc pl-5 text-[13.5px] text-ink-soft">{item.issues.map((x) => <li key={x}>{x}</li>)}</ul>}
              {item.content && (
                <details className="mt-3 text-[14.5px]">
                  <summary className="cursor-pointer font-medium text-forest">Read the explanation</summary>
                  <Preview content={item.content} lang={item.language} />
                </details>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={!item.content} onClick={() => setEditing(item)}>Edit</Button>
                {item.reports > 0 && (item.state === 'hidden' || item.state === 'ready' || item.state === 'edited') && (
                  <Button size="sm" variant="ghost" loading={keep.isPending && keep.variables?.key === item.key} onClick={() => keep.mutate(item)}>It’s correct, keep it</Button>
                )}
                {item.edited && <Button size="sm" variant="ghost" onClick={() => setDiscarding(item)}>Remove our version</Button>}
              </div>
            </Card>
          </article>
        ))}
      </div>
      {editing?.content && <EditModal key={editing.key} item={editing} content={editing.content} url={url(editing)} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void refresh(); }} />}
      <ConfirmDialog
        open={Boolean(discarding)}
        onClose={() => setDiscarding(null)}
        onConfirm={() => discarding && discard.mutate(discarding)}
        loading={discard.isPending}
        tone="danger"
        title="Remove your school’s version?"
        confirmLabel="Remove"
        message="Your edits will be deleted and the original explanation will be used again."
      />
    </>
  );
}

function Preview({ content: c, lang }: { content: FeedbackEditInput; lang: 'en' | 'ta' }) {
  return (
    <div className="mt-2 space-y-3" {...(lang === 'ta' ? { lang: 'ta' } : {})}>
      <ol className="list-decimal pl-5">{c.whyRight.map((s, i) => <li key={i}>{s}</li>)}</ol>
      {c.wrongOptions.map((w) => <p key={w.optionText}><strong>{w.optionText}:</strong> {w.thinking} {w.idea} {w.workedStep}</p>)}
      <p>{c.basics.idea} {c.basics.workedStep} {c.basics.buildingBlock}</p>
      <ul className="list-disc pl-5">{c.tips.map((t) => <li key={t.type}>{t.text}</li>)}</ul>
      <p>{c.check.question} {c.check.options.map((o) => `${o.id}. ${o.text}`).join('  ')} ({c.check.correctOptionId}) {c.check.explanation}</p>
      <p>{c.revise}</p>
    </div>
  );
}

function EditModal({ item, content, url, onClose, onSaved }: { item: FeedbackReviewItem; content: FeedbackEditInput; url: string; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(content);
  const save = useMutation({
    mutationFn: () => api.put(url, v),
    onSuccess: () => { toast.success('Saved for your school.'); onSaved(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const set = (patch: Partial<FeedbackEditInput>) => setV((x) => ({ ...x, ...patch }));
  const at = <T,>(list: T[], i: number, next: T) => list.map((x, j) => (j === i ? next : x));
  const setWrong = (i: number, patch: Partial<FeedbackEditInput['wrongOptions'][number]>) => set({ wrongOptions: at(v.wrongOptions, i, { ...v.wrongOptions[i], ...patch }) });
  const texts = [v.revise, v.check.question, v.check.explanation, ...v.check.options.map((o) => o.text), ...v.whyRight, ...v.tips.map((t) => t.text), ...Object.values(v.basics), ...v.wrongOptions.flatMap((w) => [w.thinking, w.idea, w.workedStep])];
  const incomplete = !v.whyRight.length || texts.some((t) => !t.trim());
  const area = (label: string, value: string, onChange: (s: string) => void) => <Textarea label={label} value={value} onChange={(e) => onChange(e.target.value)} maxLength={2000} />;
  const heading = (text: string) => <h3 className="text-[15px] font-semibold">{text}</h3>;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Edit explanation: question ${item.number}`}
      description={`${LANGUAGE[item.language]}, Class ${item.band}. Used only in your school.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={incomplete} onClick={() => save.mutate()}>Save</Button></>}
    >
      <div className="space-y-5">
        <p className="font-medium">{item.question}</p>
        {incomplete && <p role="status" className="text-[13.5px] text-ink-muted">Fill in every part to save.</p>}
        <section className="space-y-3">
          {heading('Why it’s right')}
          {v.whyRight.map((s, i) => <div key={i}>{area(`Step ${i + 1}`, s, (t) => set({ whyRight: at(v.whyRight, i, t) }))}</div>)}
          {v.whyRight.length < 3 && <Button size="sm" variant="ghost" onClick={() => set({ whyRight: [...v.whyRight, ''] })}>Add step</Button>}
          {v.whyRight.length > 1 && <Button size="sm" variant="ghost" onClick={() => set({ whyRight: v.whyRight.slice(0, -1) })}>Remove last step</Button>}
        </section>
        {v.wrongOptions.map((w, i) => (
          <section key={w.optionText} className="space-y-3">
            {heading(`If the student chose “${w.optionText}”`)}
            {area('Their thinking', w.thinking, (t) => setWrong(i, { thinking: t }))}
            {area('The idea', w.idea, (t) => setWrong(i, { idea: t }))}
            {area('Worked step', w.workedStep, (t) => setWrong(i, { workedStep: t }))}
          </section>
        ))}
        <section className="space-y-3">
          {heading('If the student guessed')}
          {area('The idea from the basics', v.basics.idea, (t) => set({ basics: { ...v.basics, idea: t } }))}
          {area('Worked example', v.basics.workedStep, (t) => set({ basics: { ...v.basics, workedStep: t } }))}
          {area('Building block to revise', v.basics.buildingBlock, (t) => set({ basics: { ...v.basics, buildingBlock: t } }))}
        </section>
        <section className="space-y-3">
          {heading('Tips for a right answer')}
          {v.tips.map((t, i) => <div key={t.type}>{area(TIP_LABEL[t.type], t.text, (text) => set({ tips: at(v.tips, i, { ...t, text }) }))}</div>)}
        </section>
        <section className="space-y-3">
          {heading('Check yourself')}
          {area('Check question', v.check.question, (t) => set({ check: { ...v.check, question: t } }))}
          {v.check.options.map((o, i) => <Input key={o.id} label={`Option ${o.id}`} value={o.text} maxLength={2000} onChange={(e) => set({ check: { ...v.check, options: at(v.check.options, i, { ...o, text: e.target.value }) } })} />)}
          <Select label="Correct option" value={v.check.correctOptionId} onChange={(e) => set({ check: { ...v.check, correctOptionId: e.target.value as 'A' | 'B' | 'C' | 'D' } })}>
            {v.check.options.map((o) => <option key={o.id} value={o.id}>{o.id}</option>)}
          </Select>
          {area('Why that is correct', v.check.explanation, (t) => set({ check: { ...v.check, explanation: t } }))}
        </section>
        {area('What to revise next', v.revise, (t) => set({ revise: t }))}
      </div>
    </Modal>
  );
}
