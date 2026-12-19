import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizBuilderPage } from '@/features/teacher/QuizBuilderPage';

type Call = { method: string; path: string; body: unknown };
const baseMaterial = { id: 'm1', title: 'Photosynthesis notes', pageCount: 3, textChars: 900, status: 'ready', stage: null, progress: { done: 3, total: 3 }, extractionMethod: 'text', ocrConfidence: null, ocrAvailable: true, createdAt: '2026-01-01', processedAt: '2026-01-01' };

function stubApi(opts: { job?: 'fails'; pageCount?: number } = {}) {
  const calls: Call[] = [];
  let uploaded = false;
  const material = { ...baseMaterial, pageCount: opts.pageCount ?? 3 };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      calls.push({ method, path: url.pathname, body: init.body instanceof FormData ? init.body : typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      const p = url.pathname;
      if (p === '/api/auth/csrf') return json(200, { data: {} });
      if (p === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [], aiConfigured: true, aiProvider: 'gemini' } });
      if ((p === '/api/teacher/materials' || p === '/api/teacher/materials/text') && method === 'POST') {
        uploaded = true;
        return json(201, { data: { material } });
      }
      if (p === '/api/teacher/materials') return json(200, { data: { items: uploaded ? [material] : [] } });
      if (p === '/api/teacher/materials/m1') return json(200, { data: { material, pages: [1, 2, 3].map((n) => ({ n, chars: 300, preview: `Page ${n} text` })) } });
      if (p === '/api/teacher/materials/m1/pages') return json(200, { data: { material } });
      if (p === '/api/ai/quizzes/generate') return json(202, { data: { jobId: 'job1' } });
      if (p === '/api/ai/jobs/job1') {
        if (opts.job === 'fails') return json(200, { data: { id: 'job1', status: 'failed', cacheHit: false, warnings: [], questions: [], error: 'The AI provider’s rate limit or usage quota was reached. Wait a minute and try again.' } });
        return json(200, { data: { id: 'job1', status: 'succeeded', cacheHit: false, bankCount: 1, warnings: [], questions: [{ questionHash: 'h1', question: 'What does photosynthesis produce?', options: [{ id: 'A', text: 'Glucose' }, { id: 'B', text: 'Nitrogen' }], correctOptionId: 'A', explanation: 'Light energy is stored as chemical energy in glucose.', topic: 'Photosynthesis', difficulty: 'Easy' }] } });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: `Unexpected ${method} ${p}` } });
    }),
  );
  return calls;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/teacher/quizzes/create']}>
        <Routes>
          <Route path="/teacher/quizzes/create" element={<QuizBuilderPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Quiz title/), 'Photosynthesis quiz');
  await waitFor(() => expect(screen.getByRole('option', { name: 'Biology' })).toBeTruthy());
  await user.selectOptions(screen.getByLabelText(/Subject/), 'Biology');
}

describe('Quiz builder: PDF generation', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('uploads a PDF inline, selects it and generates from its pages only', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: /From a PDF/ }));
    await user.upload(screen.getByLabelText('File or photos'), new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect((screen.getByLabelText('Material') as HTMLSelectElement).value).toBe('m1'));
    const upload = calls.find((c) => c.path === '/api/teacher/materials' && c.method === 'POST')!;
    expect(upload.body).toBeInstanceOf(FormData);
    expect(((upload.body as FormData).get('file') as File).name).toBe('notes.pdf');

    await fillSettings(user);
    await user.click(await screen.findByRole('button', { name: '2' })); // choose page 2 only
    await user.selectOptions(screen.getByLabelText('Written for class'), '9-10');
    await user.selectOptions(screen.getByLabelText('Question type'), 'true_false');
    expect((screen.getByLabelText('Options each') as HTMLSelectElement).value).toBe('2');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('1 questions ready for review')).toBeTruthy();
    expect(screen.getByText('1 approved, from the question bank')).toBeTruthy();
    expect(screen.queryByText('Newly generated')).toBeNull();
    const gen = calls.find((c) => c.path === '/api/ai/quizzes/generate')!;
    expect(gen.body).toMatchObject({ subject: 'Biology', source: { method: 'pdf', materialId: 'm1', pages: [2] }, classBand: '9-10', difficulty: 'Mixed', questionCount: 10, questionType: 'true_false' });
    // The API key never reaches the browser: no request or response carries it.
    expect(JSON.stringify(calls)).not.toMatch(/api[_-]?key/i);
  });

  it('rejects a PDF over 20 MB before uploading it', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: /From a PDF/ }));
    const big = new File(['%PDF-1.4'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    await user.upload(screen.getByLabelText('File or photos'), big);
    expect(await screen.findByText('Files can be up to 20 MB')).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/teacher/materials' && c.method === 'POST')).toBe(false);
  });

  it('uploads several photos together and refuses a mix of files', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: /photos/ }));
    const photo = (n: number) => new File(['jpg'], `page${n}.jpg`, { type: 'image/jpeg' });
    await user.upload(screen.getByLabelText('File or photos'), [photo(1), new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' })]);
    expect(await screen.findByText(/Choose one PDF or Word/)).toBeTruthy();
    await user.upload(screen.getByLabelText('File or photos'), [photo(1), photo(2)]);
    await waitFor(() => expect((screen.getByLabelText('Material') as HTMLSelectElement).value).toBe('m1'));
    const posts = calls.filter((c) => c.path === '/api/teacher/materials' && c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect((posts[0].body as FormData).getAll('photos').map((f) => (f as File).name)).toEqual(['page1.jpg', 'page2.jpg']);
  });

  it('uses pasted text as the material', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: /photos or text/ }));
    await user.click(screen.getByRole('button', { name: 'Paste text' }));
    const use = screen.getByRole('button', { name: 'Use this text' }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    const text = 'Stomata let carbon dioxide into the leaf. '.repeat(6).trim();
    await user.click(screen.getByLabelText('Text for the quiz'));
    await user.paste(text);
    await user.click(use);
    await waitFor(() => expect((screen.getByLabelText('Material') as HTMLSelectElement).value).toBe('m1'));
    expect(calls.find((c) => c.path === '/api/teacher/materials/text')!.body).toMatchObject({ text });
  });

  it('asks for pages of a long textbook and reads only those before generating', async () => {
    const calls = stubApi({ pageCount: 400 });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: /From a PDF/ }));
    await user.upload(screen.getByLabelText('File or photos'), new File(['%PDF-1.4'], 'book.pdf', { type: 'application/pdf' }));
    const range = await screen.findByLabelText('Pages for this quiz');
    await fillSettings(user);
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(calls.some((c) => c.path === '/api/ai/quizzes/generate')).toBe(false); // pages are required

    await user.type(range, '1-60');
    expect(screen.getByText('Choose up to 50 pages. You chose 60.')).toBeTruthy();
    await user.clear(range);
    await user.type(range, '12-14, 45');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('1 questions ready for review')).toBeTruthy();
    const order = calls.filter((c) => c.method === 'POST' && /pages|generate/.test(c.path));
    expect(order.map((c) => c.path)).toEqual(['/api/teacher/materials/m1/pages', '/api/ai/quizzes/generate']);
    expect(order[0].body).toEqual({ pages: [12, 13, 14, 45] });
    expect(order[1].body).toMatchObject({ source: { method: 'pdf', materialId: 'm1', pages: [12, 13, 14, 45] } });
  });

  it('shows the server’s generation error instead of failing silently', async () => {
    stubApi({ job: 'fails' });
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('Topic'), 'Photosynthesis');
    await fillSettings(user);
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('Generation failed')).toBeTruthy();
    expect(screen.getAllByText(/usage quota was reached/).length).toBeGreaterThan(0);
  });
});
