import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { forgotPasswordSchema } from '@portal/shared';
import type { z } from 'zod';
import { Button, Input, Modal, Notice } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

type Values = z.infer<typeof forgotPasswordSchema>;

export function ForgotPasswordModal({ open, onClose, emailAvailable, initialUsername }: { open: boolean; onClose: () => void; emailAvailable: boolean; initialUsername?: string }) {
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, reset, formState } = useForm<Values>({ resolver: zodResolver(forgotPasswordSchema) });

  useEffect(() => {
    if (open) {
      reset({ username: initialUsername ?? '' });
      setResult(null);
      setError(null);
    }
  }, [open, initialUsername, reset]);

  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      const res = await api.post<{ message: string }>('/auth/forgot-password', v);
      setResult(res.message);
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reset your password"
      description="Accounts are managed by your institution."
      footer={
        result ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={submit} loading={formState.isSubmitting}>
              Send reset link
            </Button>
          </>
        )
      }
    >
      {result ? (
        <Notice tone="success" title="Request received">
          {result}
        </Notice>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="text-[14px] text-ink-soft">
            {emailAvailable
              ? 'If your account has an email address on file, we’ll send a link to choose a new password. The link expires after one hour.'
              : 'Email delivery isn’t set up for this portal yet, so ask your institution administrator (or the platform administrator, for institution accounts) to issue a password reset link.'}
          </p>
          {error && <Notice tone="danger">{error}</Notice>}
          <Input label="Username" autoComplete="username" autoCapitalize="none" error={formState.errors.username?.message} {...register('username')} />
        </form>
      )}
    </Modal>
  );
}
