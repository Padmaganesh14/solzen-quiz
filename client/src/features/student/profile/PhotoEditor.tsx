import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertCircle, Camera, CheckCircle2, Loader2 } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { PHOTO_KEY, StudentAvatar, useStudentPhoto } from '../shell/StudentAvatar';

const MAX_MB = 5;
const ACCEPT = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';

/** Why this file can't be used, or null when it can. The server checks the contents again. */
export function photoProblem(file: File): string | null {
  const typed = file.type ? /^image\/(jpeg|png|webp)$/.test(file.type) : /\.(jpe?g|png|webp)$/i.test(file.name);
  if (!typed) return 'Choose a JPG, PNG or WEBP photo.';
  if (!file.size) return 'This file is empty. Choose another photo.';
  if (file.size > MAX_MB * 1024 * 1024) return `This photo is ${(file.size / 1024 / 1024).toFixed(1)} MB. Choose one up to ${MAX_MB} MB.`;
  return null;
}

type Busy = 'saving' | 'removing' | null;
type Message = { tone: 'ok' | 'error'; text: string } | null;

/** The profile picture with its actions. A chosen file is only previewed; nothing is sent before Save. */
export function PhotoEditor({ name, children }: { name: string; children: ReactNode }) {
  const qc = useQueryClient();
  const saved = useStudentPhoto();
  const input = useRef<HTMLInputElement>(null);
  const picture = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<{ file: File; url: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message>(null);

  useEffect(() => () => { if (draft) URL.revokeObjectURL(draft.url); }, [draft]);

  const hasPhoto = Boolean(saved.data);
  const pick = () => input.current?.click();
  const done = (next: Message) => {
    setMessage(next);
    picture.current?.focus(); // the button that was pressed is about to disappear
  };

  const choose = (file?: File) => {
    if (!file) return; // the file picker was closed; keep everything as it is
    setConfirming(false);
    const problem = photoProblem(file);
    if (problem) return setMessage({ tone: 'error', text: problem });
    setMessage(null);
    setDraft({ file, url: URL.createObjectURL(file) });
  };

  const cancel = () => {
    setDraft(null);
    setConfirming(false);
    done(null);
  };

  const save = async () => {
    if (!draft || busy) return;
    setBusy('saving');
    setMessage(null);
    try {
      const body = new FormData();
      body.append('photo', draft.file);
      await api.put('/student/profile/photo', body);
      // Show what the server stored, everywhere at once, before the preview goes away.
      await qc.invalidateQueries({ queryKey: PHOTO_KEY });
      setDraft(null);
      done({ tone: 'ok', text: 'Photo saved.' });
    } catch (err) {
      setMessage({ tone: 'error', text: `Your photo was not saved. ${errorMessage(err)}` });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy('removing');
    setMessage(null);
    try {
      await api.del('/student/profile/photo');
      await qc.cancelQueries({ queryKey: PHOTO_KEY });
      qc.setQueryData(PHOTO_KEY, null);
      setConfirming(false);
      done({ tone: 'ok', text: 'Photo removed.' });
    } catch (err) {
      setMessage({ tone: 'error', text: `Your photo was not removed. ${errorMessage(err)}` });
    } finally {
      setBusy(null);
    }
  };

  const status = busy === 'saving' ? 'Saving your photo…' : busy === 'removing' ? 'Removing your photo…' : draft && !message ? 'Preview only. Save to keep this photo.' : message?.tone === 'ok' ? message.text : '';

  return (
    <>
      <input ref={input} type="file" accept={ACCEPT} hidden aria-label="Profile photo file" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
      <button ref={picture} type="button" onClick={pick} disabled={busy !== null} aria-label={hasPhoto || draft ? 'Choose a different profile photo' : 'Add a profile photo'} className="s-photo relative shrink-0 rounded-full">
        <StudentAvatar name={name} src={draft?.url ?? saved.data} className={clsx('s-portrait h-24 w-24 text-[34px] sm:h-28 sm:w-28 sm:text-[40px] lg:h-32 lg:w-32 lg:text-[46px]', draft && 's-portrait-draft')} />
        <span aria-hidden className="s-photo-badge">{busy ? <Loader2 className="h-[18px] w-[18px] animate-spin" /> : <Camera className="h-[18px] w-[18px]" />}</span>
      </button>
      <div className="min-w-0 max-w-full flex-1">
        {children}
        <div role="group" aria-label="Profile photo" className="mt-5 flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
          {draft ? (
            <>
              <button type="button" onClick={save} disabled={busy !== null} className="s-btn s-btn-gold">{busy === 'saving' ? 'Saving…' : 'Save photo'}</button>
              <button type="button" onClick={cancel} disabled={busy !== null} className="s-btn s-btn-quiet">Cancel</button>
            </>
          ) : confirming ? (
            <>
              <p className="w-full text-[14.5px]">Remove your photo? Your initials will be shown instead.</p>
              <button type="button" onClick={remove} disabled={busy !== null} className="s-btn s-btn-danger">{busy === 'removing' ? 'Removing…' : 'Yes, remove'}</button>
              <button type="button" onClick={cancel} disabled={busy !== null} className="s-btn s-btn-quiet">Keep photo</button>
            </>
          ) : (
            <>
              <button type="button" onClick={pick} className="s-btn s-btn-quiet">{hasPhoto ? 'Change photo' : 'Add photo'}</button>
              {hasPhoto && <button type="button" onClick={() => { setMessage(null); setConfirming(true); }} className="s-btn s-btn-quiet">Remove photo</button>}
            </>
          )}
        </div>
        <p role="status" className={clsx('s-soft flex items-center justify-center gap-2 text-[13.5px] sm:justify-start', status && 'mt-3')}>
          {status && message?.tone === 'ok' && !busy && <CheckCircle2 className="s-teal h-4 w-4 shrink-0" aria-hidden />}{status}
        </p>
        {message?.tone === 'error' && (
          <p role="alert" className="s-red mt-3 flex items-start justify-center gap-2 text-left text-[14px] sm:justify-start"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {message.text}</p>
        )}
        {!draft && !confirming && !message && !hasPhoto && <p className="s-muted mt-3 text-[13px]">JPG, PNG or WEBP, up to {MAX_MB} MB. Only you can see it.</p>}
      </div>
    </>
  );
}
