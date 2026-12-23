import { useEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { AlertCircle, Check, ClipboardPaste, FileImage, FileText, FileType2, Library, Loader2, Paperclip, ScrollText, Sparkles, X } from 'lucide-react';
import { MAX_QUIZ_PAGES } from '@portal/shared';
import { UPLOAD_ACCEPT } from '@/lib/uploads';
import type { Material } from '../api';
import { formatPages } from './Pages';
import { kindOf } from './helpers';

/*
 * The conversational composer: one text box with attachment chips above it and a toolbar below.
 * With material attached the text is an optional focus instruction; without, it is the topic
 * (one per line for several topics). Files can be dropped anywhere on the composer.
 */

export interface Attachment {
  key: string;
  origin: 'upload' | 'library';
  name: string;
  /** Local upload state before the server has returned a material. */
  uploading?: boolean;
  /** An upload or processing problem, shown on the chip. */
  error?: string;
  material?: Material;
  /** Chosen pages; empty means all pages (only allowed for files within the page limit). */
  pages: number[];
}

const KIND_ICON = { PDF: FileText, DOCX: FileType2, Photos: FileImage, Text: ScrollText } as const;
export const isBusy = (m?: Pick<Material, 'status'>) => m?.status === 'uploaded' || m?.status === 'processing';
export const needsPages = (a: Attachment) => Boolean(a.material && a.material.status === 'ready' && a.material.pageCount > MAX_QUIZ_PAGES && a.pages.length === 0);

function chipStatus(a: Attachment): { text: string; tone: 'muted' | 'busy' | 'warn' | 'error' } {
  if (a.error) return { text: a.error, tone: 'error' };
  if (a.uploading) return { text: 'Uploading…', tone: 'busy' };
  const m = a.material;
  if (!m) return { text: '', tone: 'muted' };
  if (isBusy(m)) {
    const of = m.progress.total ? ` ${m.progress.done}/${m.progress.total}` : '';
    return { text: m.stage === 'ocr' ? `Reading scanned pages${of}…` : `Reading pages${of}…`, tone: 'busy' };
  }
  if (m.status === 'needs_ocr') return { text: 'No readable text (looks scanned; OCR is off on this server)', tone: 'error' };
  if (m.status === 'failed') return { text: m.error ?? 'This file could not be read', tone: 'error' };
  if (needsPages(a)) return { text: `${m.pageCount} pages · choose up to ${MAX_QUIZ_PAGES}`, tone: 'warn' };
  return { text: a.pages.length ? `Pages ${formatPages(a.pages)} of ${m.pageCount}` : `${m.pageCount} page${m.pageCount === 1 ? '' : 's'} · all used`, tone: 'muted' };
}

/** Real progress only: a moving bar while the amount is unknown, a filled one when the server reports pages read. */
function ChipProgress({ a }: { a: Attachment }) {
  const p = a.material?.progress;
  const known = !a.uploading && p && p.total > 0;
  return (
    <span
      role="progressbar"
      aria-label={a.uploading ? `Uploading ${a.name}` : `Reading ${a.name}`}
      {...(known ? { 'aria-valuemin': 0, 'aria-valuemax': p.total, 'aria-valuenow': p.done } : {})}
      className="t-chip-track absolute inset-x-0 bottom-0 h-[3px] overflow-hidden"
    >
      <span className={clsx('t-chip-bar block h-full', !known && 't-chip-bar-moving')} style={known ? { width: `${Math.min(100, (p.done / p.total) * 100)}%` } : undefined} />
    </span>
  );
}

function AttachmentChip({ a, onRemove, onPages, disabled }: { a: Attachment; onRemove: () => void; onPages?: () => void; disabled?: boolean }) {
  const kind = a.material ? kindOf(a.material as Material & { kind?: string }) : a.name === 'Pasted text' ? 'Text' : /\.(jpe?g|png)$/i.test(a.name) || /^\d+ photos$/.test(a.name) ? 'Photos' : /\.docx$/i.test(a.name) ? 'DOCX' : 'PDF';
  const Icon = KIND_ICON[kind];
  const s = chipStatus(a);
  const ready = a.material?.status === 'ready' && !a.error;
  const ownLine = s.tone === 'error' || s.tone === 'warn';
  const status = s.text && (
    <span className={clsx('truncate', ownLine && 'mt-0.5 block', s.tone === 'error' ? 'text-danger' : s.tone === 'warn' ? 'text-warning' : 'text-ink-muted')} title={s.text} role={s.tone === 'error' ? 'alert' : undefined}>
      {s.text}
    </span>
  );
  return (
    <li className={clsx('t-chip group relative flex min-w-0 max-w-full items-center gap-3 overflow-hidden rounded-2xl py-2.5 pl-2.5 pr-2 sm:max-w-[440px]', s.tone === 'error' && 't-chip-error')}>
      <span className={clsx('t-chip-icon relative grid h-10 w-10 shrink-0 place-items-center rounded-xl', `t-kind-${kind.toLowerCase()}`)}>
        {s.tone === 'error' ? <AlertCircle className="h-[18px] w-[18px]" aria-hidden /> : <Icon className="h-[18px] w-[18px]" aria-hidden />}
        {ready && !needsPages(a) && (
          <span className="t-chip-tick absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full" aria-hidden>
            <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
          </span>
        )}
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[13.5px] font-semibold text-ink" title={a.name}>
          {a.name}
        </span>
        <span className="mt-1 block min-w-0 text-[12px]">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="t-chip-kind shrink-0 font-semibold">{kind}</span>
            <span className="shrink-0 text-ink-muted" aria-hidden>
              ·
            </span>
            <span className="shrink-0 text-ink-muted">{a.origin === 'library' ? 'From Materials' : 'New upload'}</span>
            {status && !ownLine && (
              <>
                <span className="shrink-0 text-ink-muted" aria-hidden>
                  ·
                </span>
                {status}
              </>
            )}
          </span>
          {ownLine && status}
        </span>
      </span>
      {ready && onPages && (
        <button type="button" onClick={onPages} disabled={disabled} className={clsx('t-chip-action h-8 shrink-0 rounded-lg px-2.5 text-[12.5px] font-semibold', needsPages(a) && 't-chip-action-warn')} aria-label={`Choose pages of ${a.name}`}>
          Pages
        </button>
      )}
      <button type="button" onClick={onRemove} disabled={disabled} className="t-chip-remove grid h-8 w-8 shrink-0 place-items-center rounded-lg" aria-label={`Remove ${a.name}`}>
        <X className="h-4 w-4" aria-hidden />
      </button>
      {s.tone === 'busy' && <ChipProgress a={a} />}
    </li>
  );
}

export function Composer({
  text,
  onText,
  attachments,
  onFiles,
  onLibrary,
  onPaste,
  onRemove,
  onPages,
  onGenerate,
  generating,
  busy,
  error,
  footer,
  libraryCount,
  textareaRef,
}: {
  text: string;
  onText: (t: string) => void;
  attachments: Attachment[];
  onFiles: (files: File[]) => void;
  onLibrary: () => void;
  onPaste: () => void;
  onRemove: (key: string) => void;
  onPages: (key: string) => void;
  onGenerate: () => void;
  generating: boolean;
  /** Something is still uploading or being read. */
  busy: boolean;
  error?: string | null;
  /** A line under the text box (topic hints, long-text suggestion). */
  footer?: ReactNode;
  libraryCount: number;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const hasMaterial = attachments.length > 0;

  // Grow with the text, up to about ten lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`;
  }, [text, textareaRef]);

  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');

  return (
    <div
      className={clsx('t-composer relative rounded-[24px]', dragging && 't-composer-drag', error && 't-composer-error')}
      onDragEnter={(e) => {
        if (!hasFiles(e) || generating) return;
        e.preventDefault();
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e) && !generating) e.preventDefault();
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setDragging(false);
        const files = [...e.dataTransfer.files];
        if (files.length && !generating) onFiles(files);
      }}
    >
      {generating && (
        <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-[24px]" aria-hidden>
          <span className="t-composer-line absolute inset-x-0 top-0 h-[3px]" />
        </span>
      )}
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-3 pt-3 sm:px-5 sm:pt-5" aria-label="Attached materials">
          {attachments.map((a) => (
            <AttachmentChip key={a.key} a={a} disabled={generating} onRemove={() => onRemove(a.key)} onPages={() => onPages(a.key)} />
          ))}
        </ul>
      )}

      <label htmlFor="quiz-composer" className="sr-only">
        {hasMaterial ? 'Instructions for SOLZEN AI (optional)' : 'Topic or teaching material'}
      </label>
      <textarea
        id="quiz-composer"
        ref={textareaRef}
        rows={3}
        value={text}
        disabled={generating}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onGenerate();
          }
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'quiz-composer-error' : 'quiz-composer-hint'}
        placeholder={hasMaterial ? 'Tell SOLZEN AI what you want students to focus on… (optional)' : 'Upload your teaching material or describe the quiz you want to create…'}
        className={clsx('block max-h-[280px] w-full resize-none bg-transparent px-5 pb-3 pt-5 text-[16px] leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 disabled:opacity-60 sm:px-7', hasMaterial ? 'min-h-[104px]' : 'min-h-[140px] sm:pt-6')}
      />

      {(error || footer) && (
        <div className="px-5 pb-3 sm:px-7">
          {error ? (
            <p id="quiz-composer-error" role="alert" className="flex items-start gap-1.5 text-[12.5px] text-danger">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {error}
            </p>
          ) : (
            footer
          )}
        </div>
      )}

      <div className="t-composer-bar mx-3 flex flex-wrap items-center gap-1.5 py-3 sm:mx-5 sm:gap-2 sm:py-4">
        <input
          ref={fileInput}
          type="file"
          accept={UPLOAD_ACCEPT}
          multiple
          className="sr-only"
          aria-label="File or photos"
          tabIndex={-1}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) onFiles(files);
          }}
        />
        <button type="button" className="t-tool inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium sm:px-3" onClick={() => fileInput.current?.click()} disabled={generating}>
          <Paperclip className="h-4 w-4" aria-hidden />
          <span>Attach</span>
        </button>
        <button type="button" className="t-tool inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium sm:px-3" onClick={onLibrary} disabled={generating}>
          <Library className="h-4 w-4" aria-hidden />
          <span>My Materials</span>
          {libraryCount > 0 && <span className="t-tool-count hidden rounded-full sm:inline px-1.5 text-[11px] font-semibold tabular-nums">{libraryCount}</span>}
        </button>
        <button type="button" className="t-tool inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium sm:px-3" onClick={onPaste} disabled={generating}>
          <ClipboardPaste className="h-4 w-4" aria-hidden />
          <span>Paste text</span>
        </button>
        <span id="quiz-composer-hint" className="sr-only">
          Attach a PDF, a Word file or photos, or drop files here. Press Control and Enter to generate.
        </span>
        <button
          type="button"
          onClick={onGenerate}
          disabled={generating || busy}
          className={clsx('t-generate inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl px-5 text-[14.5px] font-semibold sm:ml-auto sm:w-auto', generating && 't-generate-busy')}
          aria-describedby={busy ? 'quiz-generate-wait' : undefined}
        >
          {generating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="t-spark h-4 w-4" aria-hidden />}
          {generating ? 'Generating…' : 'Generate questions'}
        </button>
        {busy && !generating && (
          <span id="quiz-generate-wait" className="sr-only">
            Wait until the material has been read
          </span>
        )}
      </div>

      {dragging && (
        <div className="t-drop pointer-events-none absolute inset-0 grid place-items-center rounded-[24px]" aria-hidden>
          <p className="flex items-center gap-2 text-[14px] font-semibold">
            <Paperclip className="h-4 w-4" />
            Drop PDF, Word or photos to attach
          </p>
        </div>
      )}
    </div>
  );
}
