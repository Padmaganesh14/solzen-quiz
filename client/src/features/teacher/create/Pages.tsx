import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { MAX_QUIZ_PAGES } from '@portal/shared';
import { Button, Input, Notice } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import type { Material } from '../api';

/* Page selection for a material, moved unchanged from the old builder: a typed range for long
   textbooks (only those pages are read) and a page grid with text previews for shorter files. */

/** "12-30, 45" → page numbers, or null when the text is not a valid list for this file. */
export function parsePages(text: string, pageCount: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    if (from < 1 || to < from || to > pageCount) return null;
    for (let n = from; n <= to; n++) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Long textbooks: the teacher types the pages, and only those are read. */
/** [12,13,14,45] → "12-14, 45". */
export function formatPages(pages: number[]): string {
  const out: string[] = [];
  const sorted = [...pages].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    out.push(start === sorted[i] ? String(start) : `${start}-${sorted[i]}`);
  }
  return out.join(', ');
}

export function PageRange({ pageCount, onChange, initial = [] }: { pageCount: number; onChange: (p: number[]) => void; initial?: number[] }) {
  const [text, setText] = useState(() => formatPages(initial));
  const parsed = parsePages(text, pageCount);
  const error = parsed === null ? `Use page numbers from 1 to ${pageCount}, such as 12-30, 45` : parsed.length > MAX_QUIZ_PAGES ? `Choose up to ${MAX_QUIZ_PAGES} pages. You chose ${parsed.length}.` : undefined;
  return (
    <div className="space-y-1">
      <Input
        label="Pages for this quiz"
        id="quiz-source-pages"
        placeholder="12-30, 45"
        value={text}
        error={error}
        onChange={(e) => {
          setText(e.target.value);
          const next = parsePages(e.target.value, pageCount);
          onChange(next && next.length <= MAX_QUIZ_PAGES ? next : []);
        }}
      />
      <p className="text-[12.5px] text-ink-muted">This file has {pageCount} pages. Choose up to {MAX_QUIZ_PAGES}; only those pages are read.</p>
    </div>
  );
}

export function PagePicker({ materialId, selected, onChange }: { materialId: string; selected: number[]; onChange: (p: number[]) => void }) {
  const q = useQuery({ queryKey: ['teacher', 'material', materialId], queryFn: () => api.get<{ material: Material; pages: Array<{ n: number; chars: number; preview: string }> }>(`/teacher/materials/${materialId}`) });
  const [preview, setPreview] = useState<number | null>(null);
  if (q.isLoading) return <p className="text-[13.5px] text-ink-muted">Loading pages…</p>;
  if (q.error) return <Notice tone="danger">{errorMessage(q.error)}</Notice>;
  const pages = q.data!.pages;
  const shown = pages.find((p) => p.n === preview);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13.5px] text-ink-soft">{selected.length ? `${selected.length} of ${pages.length} pages selected` : `All ${pages.length} pages will be used`}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => onChange([])}>Use all pages</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pages">
        {pages.map((p) => {
          const on = selected.includes(p.n);
          return (
            <button
              key={p.n}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((x) => x !== p.n) : [...selected, p.n].sort((a, b) => a - b))}
              onMouseEnter={() => setPreview(p.n)}
              onFocus={() => setPreview(p.n)}
              className={clsx('h-9 min-w-9 rounded-md border px-2 text-[13px] tabular-nums transition-colors', on ? 'border-forest bg-forest text-white' : p.chars < 40 ? 'border-line bg-ivory text-ink-muted' : 'border-line bg-white hover:border-forest-500/50')}
              title={p.chars < 40 ? 'Little or no text on this page' : undefined}
            >
              {p.n}
            </button>
          );
        })}
      </div>
      <div className="rounded-lg border border-line bg-ivory/60 p-3">
        <p className="eyebrow mb-1">{shown ? `Page ${shown.n} preview` : 'Hover a page to preview its extracted text'}</p>
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[13px] text-ink-soft">{shown ? shown.preview || 'No text found on this page.' : ''}</p>
      </div>
    </div>
  );
}

