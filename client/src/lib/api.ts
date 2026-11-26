export interface FieldError {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: FieldError[],
    public details?: unknown,
    /** Seconds the server asked us to wait (429 rate limits, 423 lockouts), when provided. */
    public retryAfter?: number,
  ) {
    super(message);
  }
}

/** Reads `Retry-After`, falling back to the draft-7 `RateLimit: …, reset=N` header. */
function retryAfterSeconds(res: Response): number | undefined {
  const header = res.headers.get('retry-after');
  if (header && /^\d+$/.test(header.trim())) return Number(header);
  if (header) {
    const at = Date.parse(header);
    if (!Number.isNaN(at)) return Math.max(0, Math.ceil((at - Date.now()) / 1000));
  }
  const reset = res.headers.get('ratelimit')?.match(/reset=(\d+)/);
  return reset ? Number(reset[1]) : undefined;
}

function readCookie(name: string) {
  return document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

let csrfPromise: Promise<void> | null = null;
async function ensureCsrf() {
  if (readCookie('tp_csrf')) return;
  csrfPromise ??= fetch('/api/auth/csrf', { credentials: 'include' }).then(() => {
    csrfPromise = null;
  });
  await csrfPromise;
}

let refreshPromise: Promise<boolean> | null = null;
/** Single-flight refresh so parallel 401s trigger only one rotation. */
function refreshSession() {
  // The CSRF cookie lasts only for the browser session, so obtain one first (remember-me after a restart).
  refreshPromise ??= ensureCsrf()
    .then(() =>
      fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': readCookie('tp_csrf') ?? '' },
      }),
    )
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => (refreshPromise = null), 0);
    });
  return refreshPromise;
}

type Body = Record<string, unknown> | unknown[] | FormData | undefined;

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: Body;
  query?: Record<string, string | number | boolean | undefined | null>;
  signal?: AbortSignal;
  /** Skip the automatic refresh-and-retry (used by auth endpoints). */
  noRefresh?: boolean;
  headers?: Record<string, string>;
}

function buildUrl(path: string, query?: RequestOptions['query']) {
  const url = new URL(`/api${path}`, window.location.origin);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  return url.pathname + url.search;
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  if (method !== 'GET') await ensureCsrf();
  const isForm = opts.body instanceof FormData;

  const send = () =>
    fetch(buildUrl(path, opts.query), {
      method,
      credentials: 'include',
      signal: opts.signal,
      headers: {
        ...(isForm || opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method !== 'GET' ? { 'X-CSRF-Token': readCookie('tp_csrf') ?? '' } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
    });

  let res = await send();
  if (res.status === 401 && !opts.noRefresh && (await refreshSession())) res = await send();

  if (res.headers.get('content-type')?.includes('text/csv')) {
    if (!res.ok) throw new ApiError(res.status, 'ERROR', 'Export failed');
    return (await res.blob()) as T;
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const err = payload?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'ERROR',
      err?.message ?? (res.status >= 500 ? 'The server is unavailable. Please try again shortly.' : 'Request failed'),
      err?.fields,
      err?.details,
      res.status === 429 || res.status === 423 ? retryAfterSeconds(res) : undefined,
    );
  }
  return payload?.data as T;
}

export const api = {
  get: <T>(path: string, query?: RequestOptions['query'], signal?: AbortSignal) => apiRequest<T>(path, { query, signal }),
  post: <T>(path: string, body?: Body) => apiRequest<T>(path, { method: 'POST', body }),
  patch: <T>(path: string, body?: Body) => apiRequest<T>(path, { method: 'PATCH', body }),
  put: <T>(path: string, body?: Body) => apiRequest<T>(path, { method: 'PUT', body }),
  del: <T>(path: string) => apiRequest<T>(path, { method: 'DELETE' }),
};

export function errorMessage(err: unknown, fallback = 'Something went wrong') {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.name !== 'AbortError') return fallback;
  return fallback;
}

export async function downloadCsv(path: string, filename: string, query?: RequestOptions['query']) {
  const blob = await apiRequest<Blob>(path, { query });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
