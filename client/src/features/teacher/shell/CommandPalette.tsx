import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { ClipboardList, CornerDownLeft, FileText, GraduationCap, Loader2, Search, Shapes, type LucideIcon } from 'lucide-react';
import type { NavItem } from '@/components/layout/nav';
import { api } from '@/lib/api';
import { useTeacherLookups } from '../api';

/*
 * Client-side search over data the teacher can already see, using the existing list endpoints
 * and the same query keys as the Quizzes, Students and Materials pages (so their cache is
 * shared and nothing extra is fetched when it is already loaded). Nothing is sent to a search
 * service; matching happens in the browser.
 */

interface QuizHit { id: string; title: string; subjectName: string; status: string; questionCount: number }
interface StudentHit { id: string; fullName: string; username: string; classNames: string[] }
interface MaterialHit { id: string; title: string; subjectName?: string; pageCount?: number }

interface Result {
  key: string;
  group: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  to: string;
}

const GROUP_LIMIT = 5;
const norm = (s: string) => s.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

export function isMac() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
}

export function CommandPalette({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: NavItem[] }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const returnFocus = useRef<Element | null>(null);

  const quizzes = useQuery({ queryKey: ['teacher', 'quizzes', ''], queryFn: () => api.get<{ items: QuizHit[] }>('/teacher/quizzes', { status: '' }), enabled: open });
  const students = useQuery({ queryKey: ['teacher', 'students', ''], queryFn: () => api.get<{ items: StudentHit[] }>('/teacher/students', { classId: '' }), enabled: open });
  const materials = useQuery({ queryKey: ['teacher', 'materials'], queryFn: () => api.get<{ items: MaterialHit[] }>('/teacher/materials'), enabled: open });
  const lookups = useTeacherLookups();
  const loading = open && (quizzes.isLoading || students.isLoading || materials.isLoading);

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement;
    setQuery('');
    setActive(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = prev;
      (returnFocus.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);

  const results = useMemo<Result[]>(() => {
    const q = norm(query.trim());
    const has = (...fields: Array<string | undefined>) => !q || fields.some((f) => f && norm(f).includes(q));
    const out: Result[] = [];
    const push = (items: Result[]) => out.push(...items.slice(0, q ? GROUP_LIMIT : items.length));
    push(pages.filter((p) => has(p.label)).map((p) => ({ key: `p:${p.to}`, group: 'Pages', label: p.label, icon: p.icon, to: p.to })));
    if (!q) return out;
    push(
      (quizzes.data?.items ?? [])
        .filter((z) => has(z.title, z.subjectName))
        .map((z) => ({ key: `q:${z.id}`, group: 'Quizzes', label: z.title, detail: `${z.subjectName} · ${z.questionCount} questions · ${z.status}`, icon: ClipboardList, to: `/teacher/quizzes/${z.id}/edit` })),
    );
    push(
      (students.data?.items ?? [])
        .filter((s) => has(s.fullName, s.username))
        .map((s) => ({ key: `s:${s.id}`, group: 'Students', label: s.fullName, detail: [s.username, s.classNames.join(', ')].filter(Boolean).join(' · '), icon: GraduationCap, to: '/teacher/students' })),
    );
    push(
      (lookups.data?.classes ?? [])
        .filter((c) => has(c.name))
        .map((c) => ({ key: `c:${c.id}`, group: 'Classes', label: c.name, detail: `${c.studentCount} student${c.studentCount === 1 ? '' : 's'}`, icon: Shapes, to: '/teacher/students' })),
    );
    push(
      (materials.data?.items ?? [])
        .filter((m) => has(m.title, m.subjectName))
        .map((m) => ({ key: `m:${m.id}`, group: 'Materials', label: m.title, detail: [m.subjectName, m.pageCount ? `${m.pageCount} pages` : ''].filter(Boolean).join(' · '), icon: FileText, to: '/teacher/materials' })),
    );
    return out;
  }, [query, pages, quizzes.data, students.data, lookups.data, materials.data]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const go = (r?: Result) => {
    if (!r) return;
    onClose();
    navigate(r.to);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(results[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Tab') {
      // Focus stays in the dialog: the input is the only focusable control.
      e.preventDefault();
    }
  };

  let lastGroup = '';
  const activeId = results[active] ? `cmd-${results[active].key}` : undefined;

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-start justify-center px-3 pt-[10vh] sm:px-4" role="presentation">
      <div className="t-backdrop absolute inset-0 animate-fade-in" onClick={onClose} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label="Search" className="t-pop relative w-full max-w-[620px] overflow-hidden rounded-2xl border border-line bg-white shadow-lift" onKeyDown={onKey}>
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="h-[18px] w-[18px] shrink-0 text-ink-muted" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search pages, quizzes, students, classes, materials…"
            className="h-14 min-w-0 flex-1 bg-transparent text-[15px] text-ink placeholder:text-ink-muted/80 focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-results"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-label="Search"
          />
          {loading && <Loader2 className="h-4 w-4 animate-spin text-ink-muted" aria-label="Loading results" />}
          <kbd className="t-kbd hidden sm:inline-block">Esc</kbd>
        </div>
        <ul ref={listRef} id="cmd-results" role="listbox" aria-label="Results" className="max-h-[min(60vh,440px)] overflow-y-auto p-2">
          {results.length === 0 ? (
            <li className="px-3 py-10 text-center text-[14px] text-ink-muted" role="presentation">
              {loading ? 'Loading your data…' : `No matches for “${query}”.`}
            </li>
          ) : (
            results.map((r, i) => {
              const header = r.group !== lastGroup ? r.group : null;
              lastGroup = r.group;
              return (
                <li key={r.key} role="presentation">
                  {header && <p className="eyebrow px-3 pb-1.5 pt-3 first:pt-1">{header}</p>}
                  <div
                    id={`cmd-${r.key}`}
                    role="option"
                    aria-selected={i === active}
                    data-index={i}
                    onMouseMove={() => setActive(i)}
                    onClick={() => go(r)}
                    className={clsx('flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5', i === active ? 'bg-forest-50' : 'hover:bg-ink/[0.03]')}
                  >
                    <span className={clsx('grid h-8 w-8 shrink-0 place-items-center rounded-lg', i === active ? 'bg-white text-forest shadow-card' : 'bg-ivory text-ink-muted')}>
                      <r.icon className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-ink">{r.label}</span>
                      {r.detail && <span className="block truncate text-[12px] text-ink-muted">{r.detail}</span>}
                    </span>
                    {i === active && <CornerDownLeft className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />}
                  </div>
                </li>
              );
            })
          )}
        </ul>
        <div className="flex items-center justify-between gap-3 border-t border-line bg-ivory/60 px-4 py-2.5 text-[11.5px] text-ink-muted">
          <span>Searches only what you can already see in the portal.</span>
          <span className="hidden items-center gap-1.5 sm:flex">
            <kbd className="t-kbd">↑</kbd>
            <kbd className="t-kbd">↓</kbd> to move <kbd className="t-kbd">↵</kbd> to open
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
