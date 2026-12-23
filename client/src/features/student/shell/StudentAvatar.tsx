import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '@/lib/api';

export const PHOTO_KEY = ['student', 'photo'];
export const initialsOf = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');

const toDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

async function fetchPhoto(): Promise<string | null> {
  const get = () => fetch('/api/student/profile/photo', { credentials: 'include' });
  let res = await get();
  if (res.status === 401) {
    await api.get('/auth/me'); // renews an expired session
    res = await get();
  }
  if (res.status === 204) return null;
  if (!res.ok) throw new Error('The photo could not be loaded');
  return toDataUrl(await res.blob());
}

/**
 * The signed-in student's own photo, loaded once and shared by the header, sidebar and profile.
 * The image itself is kept in the query cache, which sign-out clears, so no link to it exists.
 */
export function useStudentPhoto() {
  return useQuery({ queryKey: PHOTO_KEY, queryFn: fetchPhoto, staleTime: Infinity, retry: 1 });
}

/** The photo, or the initials when there is none or it can't be shown. Decorative: the name is always beside it. */
export function StudentAvatar({ name, src, className = 's-avatar' }: { name: string; src?: string | null; className?: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  return (
    <span aria-hidden className={clsx(className, 'overflow-hidden')}>
      {src && !broken ? <img src={src} alt="" className="h-full w-full object-cover" onError={() => setBroken(true)} /> : initialsOf(name)}
    </span>
  );
}
