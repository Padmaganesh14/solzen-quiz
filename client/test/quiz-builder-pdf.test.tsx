import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizBuilderPage } from '@/features/teacher/QuizBuilderPage';

type Call = { method: string; path: string; body: unknown };
const baseMaterial = { id: 'm1', title: 'Photosynthesis notes', kind: 'pdf', originalName: 'notes.pdf', pageCount: 3, textChars: 900, status: 'ready', stage: null, progress: { done: 3, total: 3 }, extractionMethod: 'text', ocrConfidence: null, ocrAvailable: true, createdAt: '2026-01-01', processedAt: '2026-01-01' };

function stubApi(opts: { job?: 'fails'; pageCount?: number; library?: Array<Record<string, unknown>> } = {}) {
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
      if (p === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [{ id: '64b000000000000000000001', name: 'Biology' }, { id: '64b000000000000000000002', name: 'Chemistry' }], aiConfigured: true, aiProvider: 'gemini' } });
      if ((p === '/api/teacher/materials' || p === '/api/teacher/materials/text') && method === 'POST') {
        uploaded = true;
        return json(201, { data: { material } });
      }
      if (p === '/api/teacher/materials') return json(200, { data: { items: [...(opts.library ?? []), ...(uploaded ? [material] : [])] } });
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

const generate = () => screen.getByRole('button', { name: /Generate questions/ });
const generateBody = (calls: Call[]) => calls.find((c) => c.path === '/api/ai/quizzes/generate')?.body as any;
const chips = () => within(screen.getByRole('list', { name: 'Attached materials' }));

async function chooseBiology(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByLabelText(/Quiz title/)) await user.click(screen.getByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.getByRole('option', { name: 'Biology' })).toBeTruthy());
  await user.selectOptions(screen.getByLabelText(/Subject/), 'Biology');
}

describe('Quiz composer: material', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('uploads a file inline, shows it as a chip, suggests the title and generates from the chosen pages', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.upload(screen.getByLabelText('File or photos'), new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' }));
    expect(await chips().findByText('Photosynthesis notes')).toBeTruthy();
    expect(chips().getByText('New upload')).toBeTruthy();
    expect(chips().getByText('PDF')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Title/ })[0].textContent).toContain('Photosynthesis notes');
    // With material attached, the text box becomes the optional instruction.
    expect(screen.getByLabelText('Instructions for SOLZEN AI (optional)')).toBeTruthy();
    await user.type(screen.getByLabelText('Instructions for SOLZEN AI (optional)'), 'Focus on the light reactions');

    await user.click(screen.getByRole('button', { name: 'Choose pages of Photosynthesis notes' }));
    await user.click(await screen.findByRole('button', { name: '2' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(chips().getByText('Pages 2 of 3')).toBeTruthy();

    await chooseBiology(user);
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await user.selectOptions(screen.getByLabelText('Written for class'), '9-10');
    await user.selectOptions(screen.getByLabelText('Question type'), 'true_false');
    expect((screen.getByLabelText('Options each') as HTMLSelectElement).value).toBe('2');
    await user.click(generate());
    expect(await screen.findByText('1 questions ready for review')).toBeTruthy();
    expect(screen.getByText('1 approved, from the question bank')).toBeTruthy();
    expect(generateBody(calls)).toMatchObject({ subject: 'Biology', source: { method: 'pdf', materialId: 'm1', pages: [2] }, instructions: 'Focus on the light reactions', classBand: '9-10', questionType: 'true_false' });
  });

  it('attaches a saved material from My Materials without uploading again, and suggests its subject', async () => {
    const calls = stubApi({ library: [{ ...baseMaterial, id: 'm1', title: 'Cell structure', subjectName: 'Biology' }] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /My Materials/ }));
    await user.click(await screen.findByRole('button', { name: /Cell structure/ }));
    expect(await chips().findByText('From Materials')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Subject/ })[0].textContent).toContain('Biology'));
    expect(screen.getByText(/from the material/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/api/teacher/materials'))).toBe(false);
    await user.click(generate());
    await waitFor(() => expect(generateBody(calls)).toBeTruthy());
    expect(generateBody(calls)).toMatchObject({ subject: 'Biology', source: { method: 'pdf', materialId: 'm1' } });
  });

  it('shows an oversized file’s problem on its chip before uploading it', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 21 * 1024 * 1024 });
    await user.upload(screen.getByLabelText('File or photos'), big);
    expect(await chips().findByText('Files can be up to 20 MB')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/teacher/materials')).toBe(false);
    await user.click(generate());
    expect(await screen.findByText('big.pdf can’t be used. Remove it and attach another file.')).toBeTruthy();
  });

  it('uploads several photos together and refuses a mix of files', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPage();
    const photo = (n: number) => new File(['img'], `page${n}.jpg`, { type: 'image/jpeg' });
    await user.upload(screen.getByLabelText('File or photos'), [photo(1), new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' })]);
    expect(await chips().findByText(/Choose one PDF or Word/)).toBeTruthy();
    await user.upload(screen.getByLabelText('File or photos'), [photo(1), photo(2)]);
    expect(await chips().findByText('Photosynthesis notes')).toBeTruthy();
    expect(chips().queryByText(/Choose one PDF or Word/)).toBeNull();
  });

  it('uses pasted text as the material', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Paste text' }));
    const use = screen.getByRole('button', { name: 'Use this text' }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    await user.click(screen.getByLabelText('Text for the quiz'));
    await user.paste('Photosynthesis converts light energy into chemical energy. '.repeat(5));
    await user.click(use);
    expect(await chips().findByText('Photosynthesis notes')).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/teacher/materials/text' && c.method === 'POST')).toBe(true);
  });

  it('offers to use long typed text as the material', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByLabelText('Topic or teaching material'));
    await user.paste('Plants make food from sunlight, water and carbon dioxide. '.repeat(4));
    await user.click(screen.getByRole('button', { name: 'Use this text as the material' }));
    expect(await chips().findByText('Photosynthesis notes')).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/teacher/materials/text' && c.method === 'POST')).toBe(true);
  });

  it('asks for pages of a long textbook and reads only those before generating', async () => {
    const calls = stubApi({ pageCount: 400 });
    const user = userEvent.setup();
    renderPage();
    await user.upload(screen.getByLabelText('File or photos'), new File(['%PDF-1.4'], 'book.pdf', { type: 'application/pdf' }));
    expect(await chips().findByText('400 pages · choose up to 50')).toBeTruthy();
    await chooseBiology(user);
    await user.click(generate());
    expect(await screen.findByText('book.pdf has 400 pages. Choose up to 50 pages to use.'.replace('book.pdf', 'Photosynthesis notes'))).toBeTruthy();
    expect(generateBody(calls)).toBeUndefined();

    await user.click(screen.getByRole('button', { name: 'Choose pages of Photosynthesis notes' }));
    const range = await screen.findByLabelText('Pages for this quiz');
    await user.type(range, '1-60');
    expect(screen.getByText('Choose up to 50 pages. You chose 60.')).toBeTruthy();
    await user.clear(range);
    await user.type(range, '12-30, 45');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(generate());
    expect(await screen.findByText('1 questions ready for review')).toBeTruthy();
    const order = calls.filter((c) => c.method === 'POST' && /pages|generate/.test(c.path));
    expect(order.map((c) => c.path)).toEqual(['/api/teacher/materials/m1/pages', '/api/ai/quizzes/generate']);
    expect((order[0].body as any).pages).toHaveLength(20);
  });

  it('shows the server’s generation error instead of failing silently', async () => {
    stubApi({ job: 'fails' });
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('Topic or teaching material'), 'Photosynthesis');
    await chooseBiology(user);
    await user.click(generate());
    expect(await screen.findByText('Generation failed')).toBeTruthy();
    expect(screen.getAllByText(/rate limit or usage quota/).length).toBeGreaterThan(0);
  });
});
