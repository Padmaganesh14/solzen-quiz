import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const text = (status: number) => new Response('', { status, headers: { 'content-type': 'text/plain' } });
const err = (status: number, code: string, message = code) => json(status, { error: { code, message } });

function clearCookies() {
  for (const c of document.cookie.split('; ')) if (c) document.cookie = `${c.split('=')[0]}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
}

/** Routes fetch calls by "METHOD path" to queued responses; records every call. */
function mockFetch(routes: Record<string, Array<Response | (() => Response) | Error>>) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push(key);
    const next = routes[key]?.shift();
    if (!next) throw new Error(`unexpected ${key}`);
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}
const setCsrf = (v = 'tok') => () => {
  document.cookie = `tp_csrf=${v}; path=/`;
  return json(200, { data: { csrfToken: v } });
};

// Let the client's single-flight refresh/CSRF promises reset (they clear on the next macrotask).
beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  clearCookies();
});
afterEach(() => vi.unstubAllGlobals());

describe('api client error handling', () => {
  it('refreshes an expired session and retries once', async () => {
    document.cookie = 'tp_csrf=tok; path=/';
    const calls = mockFetch({
      'GET /api/teacher/materials/m1': [err(401, 'UNAUTHORIZED'), json(200, { data: { ok: 1 } })],
      'POST /api/auth/refresh': [json(200, { data: {} })],
    });
    await expect(api.get('/teacher/materials/m1')).resolves.toEqual({ ok: 1 });
    expect(calls).toEqual(['GET /api/teacher/materials/m1', 'POST /api/auth/refresh', 'GET /api/teacher/materials/m1']);
  });

  it('reports 401 when the refresh is genuinely rejected (session over)', async () => {
    document.cookie = 'tp_csrf=tok; path=/';
    mockFetch({
      'GET /api/teacher/materials/m1': [err(401, 'UNAUTHORIZED')],
      'POST /api/auth/refresh': [err(401, 'UNAUTHORIZED')],
    });
    await expect(api.get('/teacher/materials/m1')).rejects.toMatchObject({ status: 401 });
  });

  it('does not turn an unreachable server into a 401 (which would sign the user out)', async () => {
    document.cookie = 'tp_csrf=tok; path=/';
    mockFetch({
      'GET /api/teacher/materials/m1': [err(401, 'UNAUTHORIZED')],
      'POST /api/auth/refresh': [text(502)],
    });
    const e = await api.get('/teacher/materials/m1').catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 503, code: 'SERVER_UNAVAILABLE' });
  });

  it('turns a network failure into a readable server-unavailable error', async () => {
    mockFetch({ 'GET /api/notifications': [new TypeError('Failed to fetch')] });
    await expect(api.get('/notifications')).rejects.toMatchObject({ status: 503, code: 'SERVER_UNAVAILABLE' });
  });

  it('shows the dev proxy message when the API is down', async () => {
    mockFetch({ 'GET /api/teacher/lookups': [err(503, 'SERVER_UNAVAILABLE', 'The API server is not reachable (ECONNREFUSED).')] });
    await expect(api.get('/teacher/lookups')).rejects.toMatchObject({ status: 503, message: 'The API server is not reachable (ECONNREFUSED).' });
  });

  it('does not send a POST without a CSRF token when the token cannot be obtained', async () => {
    const calls = mockFetch({ 'GET /api/auth/csrf': [text(502)] });
    await expect(api.post('/ai/quizzes/generate', {})).rejects.toMatchObject({ status: 503, code: 'SERVER_UNAVAILABLE' });
    expect(calls).toEqual(['GET /api/auth/csrf']);
  });

  it('fetches a fresh CSRF token and retries once after a CSRF 403', async () => {
    document.cookie = 'tp_csrf=stale; path=/';
    const headers: string[] = [];
    const calls = mockFetch({
      'POST /api/ai/quizzes/generate': [err(403, 'CSRF'), json(202, { data: { jobId: 'j1' } })],
      'GET /api/auth/csrf': [setCsrf('fresh')],
    });
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    await expect(api.post('/ai/quizzes/generate', {})).resolves.toEqual({ jobId: 'j1' });
    for (const [, init] of f.mock.calls) if (init?.method === 'POST') headers.push((init.headers as Record<string, string>)['X-CSRF-Token']);
    expect(calls).toEqual(['POST /api/ai/quizzes/generate', 'GET /api/auth/csrf', 'POST /api/ai/quizzes/generate']);
    expect(headers).toEqual(['stale', 'fresh']);
  });

  it('does not retry a genuine authorization 403', async () => {
    document.cookie = 'tp_csrf=tok; path=/';
    const calls = mockFetch({ 'POST /api/ai/quizzes/generate': [err(403, 'FORBIDDEN', 'You do not have permission to perform this action')] });
    await expect(api.post('/ai/quizzes/generate', {})).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(calls).toEqual(['POST /api/ai/quizzes/generate']);
  });
});
