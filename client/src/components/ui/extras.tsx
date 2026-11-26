import { useState } from 'react';
import clsx from 'clsx';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Field } from './form';
import { Modal } from './Modal';
import { Button, Notice } from './primitives';

/** Checkbox list for choosing several items (classes, subjects, students). */
export function MultiSelect({ label, options, value, onChange, hint, emptyText = 'Nothing to choose yet', maxHeight = 180 }: { label?: string; options: Array<{ id: string; name: string; detail?: string }>; value: string[]; onChange: (v: string[]) => void; hint?: string; emptyText?: string; maxHeight?: number }) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <Field label={label} hint={hint}>
      <div className="overflow-y-auto rounded-lg border border-line bg-white" style={{ maxHeight }} role="group" aria-label={label}>
        {options.length === 0 ? (
          <p className="px-3 py-3 text-[13.5px] text-ink-muted">{emptyText}</p>
        ) : (
          options.map((o) => {
            const on = value.includes(o.id);
            return (
              <label key={o.id} className={clsx('flex cursor-pointer items-center gap-2.5 border-b border-line/60 px-3 py-2 text-[14px] last:border-b-0 hover:bg-forest-50/50', on && 'bg-forest-50/60')}>
                <input type="checkbox" checked={on} onChange={() => toggle(o.id)} className="h-4 w-4 accent-forest" />
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                {o.detail && <span className="text-[12px] text-ink-muted">{o.detail}</span>}
              </label>
            );
          })
        )}
      </div>
    </Field>
  );
}

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <input readOnly value={value} className="input font-mono text-[12.5px]" onFocus={(e) => e.currentTarget.select()} aria-label="Link" />
      <Button
        variant="secondary"
        icon={copied ? Check : Copy}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            toast.error('Copy failed. Select the link and copy it manually.');
          }
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

export interface CredentialResult {
  link?: string;
  inviteUrl?: string;
  emailed: boolean;
  type?: 'invite' | 'reset';
  expiresIn?: string;
}

/** Shows a one-time invitation or reset link after provisioning. The link is never retrievable again. */
export function CredentialLinkModal({ result, onClose, name }: { result: CredentialResult | null; onClose: () => void; name?: string }) {
  const link = result?.link ?? result?.inviteUrl;
  const isInvite = result?.type === 'invite' || Boolean(result?.inviteUrl);
  return (
    <Modal open={Boolean(result)} onClose={onClose} title={isInvite ? 'Invitation link' : 'Password reset link'} footer={<Button onClick={onClose}>Done</Button>}>
      <div className="space-y-4">
        {result?.emailed ? (
          <Notice tone="success">The link has been emailed{name ? ` to ${name}` : ''}. You can also share it directly.</Notice>
        ) : (
          <Notice tone="warning">No email was sent (no address on file or email isn’t configured). Share this link with the user through a trusted channel.</Notice>
        )}
        {link && <CopyField value={link} />}
        <p className="text-[13px] text-ink-muted">
          The link works once and expires in {result?.expiresIn ?? (isInvite ? '7 days' : '1 hour')}. It won’t be shown again; issue a new one if it’s lost.
        </p>
      </div>
    </Modal>
  );
}
