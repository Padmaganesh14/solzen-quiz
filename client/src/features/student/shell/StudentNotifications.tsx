import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Award, Bell, Rocket, type LucideIcon } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/format';

interface NotificationItem {
  id: string;
  type?: string;
  title: string;
  body?: string;
  link?: string;
  readAt?: string | null;
  createdAt: string;
}

const ICONS: Record<string, LucideIcon> = { badge_earned: Award, level_up: Rocket };

/** Closes a popover on an outside click or Escape (which also returns focus to its button). */
export function useDismiss(open: boolean, close: () => void) {
  const root = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      closeRef.current();
      root.current?.querySelector('button')?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return root;
}

/** Same endpoints, cache key and polling as the notification menu in AppShell. */
export function StudentNotifications() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const root = useDismiss(open, () => setOpen(false));
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<{ items: NotificationItem[]; unread: number }>('/notifications'),
    refetchInterval: 60_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const markRead = useMutation({ mutationFn: (id: string) => api.post(`/notifications/${id}/read`), onSuccess: refresh });
  const markAll = useMutation({ mutationFn: () => api.post('/notifications/read-all'), onSuccess: refresh });
  const unread = q.data?.unread ?? 0;

  return (
    <div className="relative" ref={root}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} className="s-icon-btn relative">
        <Bell className="h-[19px] w-[19px]" aria-hidden />
        {unread > 0 && <span aria-hidden className="s-dot absolute right-2.5 top-2.5" />}
      </button>
      {open && (
        <div className="s-pop fixed inset-x-3 top-[68px] z-40 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[370px]">
          <div className="s-rule-b flex items-center justify-between px-4 py-3">
            <p className="font-display text-[17px] font-semibold">Notifications</p>
            {unread > 0 && (
              <button type="button" onClick={() => markAll.mutate()} className="s-link text-[13px]">
                Mark all read
              </button>
            )}
          </div>
          <ul className="max-h-[min(60vh,380px)] overflow-y-auto">
            {q.error ? (
              <li className="px-4 py-8 text-center text-[13.5px]">{errorMessage(q.error)}</li>
            ) : q.data?.items.length ? (
              q.data.items.map((n) => {
                const Icon = ICONS[n.type ?? ''] ?? Bell;
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        if (!n.readAt) markRead.mutate(n.id);
                        if (n.link) navigate(n.link);
                      }}
                      className={clsx('s-note s-rule-b flex w-full gap-3 px-4 py-3 text-left', !n.readAt && 's-note-unread')}
                    >
                      <span className="s-chip-icon mt-0.5 h-8 w-8">
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] font-medium">
                          {n.title}
                          {!n.readAt && <span className="sr-only"> (unread)</span>}
                        </span>
                        {n.body && <span className="s-muted mt-0.5 line-clamp-2 block text-[12.5px]">{n.body}</span>}
                        <span className="s-muted mt-1 block text-[12px]">{formatRelative(n.createdAt)}</span>
                      </span>
                    </button>
                  </li>
                );
              })
            ) : (
              <li className="s-muted px-4 py-8 text-center text-[13.5px]">{q.isLoading ? 'Loading…' : 'You’re all caught up.'}</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
