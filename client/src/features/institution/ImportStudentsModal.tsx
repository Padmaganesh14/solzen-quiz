import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, FileUp } from 'lucide-react';
import { Badge, Button, Modal, Notice } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface PreviewRow {
  line: number;
  fullName?: string;
  username?: string;
  email?: string;
  className?: string;
  credential: string;
  errors: string[];
}
interface ImportResult {
  committed: boolean;
  total: number;
  invalid: number;
  rows?: PreviewRow[];
  created?: Array<{ username: string; inviteUrl?: string }>;
}

const TEMPLATE = 'fullName,username,email,class,password\nAsha Kapoor,asha.kapoor,asha@example.com,Grade 9 – A,\n';

export function ImportStudentsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);

  const close = () => {
    setCsv('');
    setFileName('');
    setResult(null);
    onClose();
  };

  const run = useMutation({
    mutationFn: (commit: boolean) => api.post<ImportResult>('/institution/students/import', { csv, commit }),
    onSuccess: (r) => {
      setResult(r);
      if (r.committed) {
        toast.success(`Imported ${r.total} students`);
        qc.invalidateQueries({ queryKey: ['institution'] });
      }
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const onFile = async (file?: File) => {
    if (!file) return;
    if (file.size > 500_000) return toast.error('CSV must be under 500 KB');
    setFileName(file.name);
    setResult(null);
    setCsv(await file.text());
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'students-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const invites = result?.created?.filter((c) => c.inviteUrl) ?? [];
  const canCommit = result && !result.committed && result.invalid === 0;

  return (
    <Modal
      open={open}
      onClose={close}
      size="xl"
      title="Import students from CSV"
      description="Validate first, then import. Nothing is created unless every row is valid."
      footer={
        result?.committed ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            {canCommit ? (
              <Button onClick={() => run.mutate(true)} loading={run.isPending}>Import {result.total} students</Button>
            ) : (
              <Button onClick={() => run.mutate(false)} loading={run.isPending} disabled={!csv}>Validate file</Button>
            )}
          </>
        )
      }
    >
      {result?.committed ? (
        <div className="space-y-4">
          <Notice tone="success" title={`${result.total} students imported`}>Accounts with a password can sign in now and will be asked to change it.</Notice>
          {invites.length > 0 && (
            <div>
              <p className="mb-2 text-[14px] font-medium">Invitation links ({invites.length})</p>
              <p className="mb-2 text-[13px] text-ink-muted">These are shown once. Download them now to share with students.</p>
              <Button
                variant="secondary"
                icon={Download}
                onClick={() => {
                  const body = 'username,inviteUrl\n' + invites.map((i) => `${i.username},${i.inviteUrl}`).join('\n');
                  const url = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'student-invitations.csv';
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Download invitation links
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-dashed border-line bg-ivory/60 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">{fileName || 'Choose a CSV file'}</p>
              <p className="text-[13px] text-ink-muted">Columns: fullName, username, email (optional), class (optional, must match a class name), password (optional; blank = invitation link).</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button variant="ghost" size="sm" onClick={downloadTemplate}>Template</Button>
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-3 text-[13px] font-medium text-white hover:bg-forest-700">
                <FileUp className="h-4 w-4" /> Browse
                <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
              </label>
            </div>
          </div>
          {result && (
            <>
              {result.invalid > 0 ? (
                <Notice tone="danger" title={`${result.invalid} of ${result.total} rows need fixing`}>Correct the file and validate again.</Notice>
              ) : (
                <Notice tone="success" title={`All ${result.total} rows are valid`}>Review below, then import.</Notice>
              )}
              <div className="max-h-[340px] overflow-auto rounded-lg border border-line">
                <table className="w-full">
                  <thead className="sticky top-0">
                    <tr>{['Line', 'Name', 'Username', 'Class', 'Sign-in', 'Issues'].map((h) => <th key={h} className="table-head">{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {result.rows?.map((r) => (
                      <tr key={r.line} className={r.errors.length ? 'bg-danger-50/40' : ''}>
                        <td className="table-cell tabular-nums text-ink-muted">{r.line}</td>
                        <td className="table-cell">{r.fullName ?? '—'}</td>
                        <td className="table-cell">{r.username ?? '—'}</td>
                        <td className="table-cell">{r.className ?? '—'}</td>
                        <td className="table-cell"><Badge>{r.credential}</Badge></td>
                        <td className="table-cell text-[13px] text-danger">{r.errors.join('; ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
