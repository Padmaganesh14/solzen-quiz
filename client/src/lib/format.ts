const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export const formatDate = (d?: string | Date | null) => (d ? dateFmt.format(new Date(d)) : '—');
export const formatDateTime = (d?: string | Date | null) => (d ? dateTimeFmt.format(new Date(d)) : '—');

export function formatRelative(d: string | Date) {
  const diff = (new Date(d).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return formatDate(d);
}

export const pct = (v?: number | null, digits = 0) => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(digits)}%`);
export const num = (v?: number | null) => (v === null || v === undefined ? '—' : new Intl.NumberFormat().format(v));
export const usd = (v?: number | null) =>
  v === null || v === undefined ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: v < 1 ? 4 : 2 }).format(v);

/** Converts a datetime-local input value to ISO and back. */
export const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
