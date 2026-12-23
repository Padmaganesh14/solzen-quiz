import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { Check, FileImage, FileText, FileType2, Loader2, ScrollText, Search } from 'lucide-react';
import { Modal } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import type { Material } from '../api';
import { kindOf } from './helpers';

const KIND_ICON = { PDF: FileText, DOCX: FileType2, Photos: FileImage, Text: ScrollText } as const;

/** Materials the teacher already uploaded, to attach without uploading again. */
export function MaterialsPicker({ open, onClose, materials, loading, attachedIds, onPick }: { open: boolean; onClose: () => void; materials: Material[]; loading: boolean; attachedIds: string[]; onPick: (m: Material) => void }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return materials.filter((m) => m.status !== 'failed' && m.status !== 'needs_ocr').filter((m) => !needle || m.title.toLowerCase().includes(needle) || m.subjectName?.toLowerCase().includes(needle));
  }, [materials, q]);

  return (
    <Modal open={open} onClose={onClose} title="My Materials" description="Attach something you uploaded before. Nothing is uploaded again." size="lg">
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
        <input className="input pl-9" placeholder="Search by title or subject" aria-label="Search materials" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {loading ? (
        <p className="flex items-center gap-2 py-8 text-[13.5px] text-ink-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading your materials…
        </p>
      ) : list.length === 0 ? (
        <div className="py-8 text-center">
          <p className="text-[14px] font-medium text-ink">{materials.length ? 'No materials match your search.' : 'You haven’t uploaded any materials yet.'}</p>
          <p className="mt-1 text-[13px] text-ink-muted">
            Attach a file in the composer, or manage files in{' '}
            <Link to="/teacher/materials" className="font-medium text-forest underline">
              Materials
            </Link>
            .
          </p>
        </div>
      ) : (
        <ul className="-mx-1 max-h-[min(55vh,420px)] space-y-1 overflow-y-auto px-1" aria-label="Materials">
          {list.map((m) => {
            const kind = kindOf(m as Material & { kind?: string });
            const Icon = KIND_ICON[kind];
            const attached = attachedIds.includes(m.id);
            const ready = m.status === 'ready';
            return (
              <li key={m.id}>
                <button
                  type="button"
                  disabled={!ready || attached}
                  onClick={() => onPick(m)}
                  className={clsx('t-pick flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left', attached && 't-pick-on')}
                >
                  <span className={clsx('t-chip-icon grid h-9 w-9 shrink-0 place-items-center rounded-lg', `t-kind-${kind.toLowerCase()}`)}>
                    {ready ? <Icon className="h-4 w-4" aria-hidden /> : <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-ink">{m.title}</span>
                    <span className="block truncate text-[12px] text-ink-muted">
                      {[kind, ready ? `${m.pageCount} page${m.pageCount === 1 ? '' : 's'}` : 'Still being read', m.subjectName, `added ${formatRelative(m.createdAt)}`].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {attached && (
                    <span className="flex shrink-0 items-center gap-1 text-[12px] font-semibold text-forest">
                      <Check className="h-3.5 w-3.5" aria-hidden /> Attached
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
