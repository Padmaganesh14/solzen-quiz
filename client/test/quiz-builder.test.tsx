import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizBuilderPage } from '@/features/teacher/QuizBuilderPage';

type Call = { method: string; path: string; body: any };

/**
 * Stubs `fetch` with the API's `{ data }` / `{ error }` envelope. The institution has no subjects
 * and no classes: the situation in which the Subject dropdown used to be impossible to fill.
 */
function stubApi(opts: { generate?: 'ok' | 'http-error' | 'job-fails' } = {}) {
  const calls: Call[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname, body });
      if (url.pathname === '/api/auth/csrf') return json(200, { data: {} });
      if (url.pathname === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [], aiConfigured: true, aiProvider: 'openai' } });
      if (url.pathname === '/api/teacher/materials') return json(200, { data: { items: [] } });
      if (url.pathname === '/api/ai/quizzes/generate') {
        if (opts.generate === 'http-error') return json(503, { error: { code: 'NOT_CONFIGURED', message: 'AI question generation is not configured.' } });
        return json(202, { data: { jobId: 'job1' } });
      }
      if (url.pathname === '/api/ai/jobs/job1') {
        if (opts.generate === 'job-fails') return json(200, { data: { id: 'job1', status: 'failed', cacheHit: false, warnings: [], error: 'The AI returned invalid questions.', questions: [] } });
        return json(200, {
          data: {
            id: 'job1',
            status: 'succeeded',
            cacheHit: false,
            warnings: [],
            questions: [{ questionHash: 'h1', question: 'What does len() return for a list?', options: [{ id: 'A', text: 'Its length' }, { id: 'B', text: 'Its sum' }], correctOptionId: 'A', explanation: 'len() returns the number of items.', topic: 'Lists', difficulty: 'Medium' }],
          },
        });
      }
      if (url.pathname === '/api/teacher/quizzes' && method === 'POST') return json(201, { data: { quiz: { id: 'quiz1' } } });
      return json(404, { error: { code: 'NOT_FOUND', message: `Unexpected ${method} ${url.pathname}` } });
    }),
  );
  return calls;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/teacher/quizzes/create']}>
        <Routes>
          <Route path="/teacher/quizzes/create" element={<QuizBuilderPage />} />
          <Route path="/teacher/quizzes/:id/edit" element={<p>Editor page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const generateCalls = (calls: Call[]) => calls.filter((c) => c.path === '/api/ai/quizzes/generate');

async function fillBasics(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Quiz title/), 'Python basics quiz');
  await user.type(screen.getByLabelText('Topic'), 'Lists and tuples');
}

describe('Quiz builder form', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers Python Programming even when the institution has no subjects', async () => {
    stubApi();
    renderPage();
    const subject = screen.getByLabelText(/Subject/) as HTMLSelectElement;
    await waitFor(() => expect(within(subject).getByRole('option', { name: 'Python Programming' })).toBeTruthy());
    // Nothing is pre-selected.
    expect(subject.value).toBe('');
  });

  it('blocks generation with a clear message and focuses Subject when it is missing', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));

    expect(await screen.findByText('Please select a subject')).toBeTruthy();
    expect(screen.queryByText(/Too small/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText(/Subject/));
    expect(generateCalls(calls)).toHaveLength(0);

    // Choosing a subject clears the error.
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Python Programming');
    await waitFor(() => expect(screen.queryByText('Please select a subject')).toBeNull());
  });

  it('focuses the first invalid field on screen (the source comes before the settings)', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('Please select a subject')).toBeTruthy();
    expect(screen.getByText(/Enter a quiz title/)).toBeTruthy();
    expect(screen.getByText(/Enter a topic/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Topic'));
    expect(generateCalls(calls)).toHaveLength(0);
  });

  it('sends the selected subject and keeps quiz settings through generation and save', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await fillBasics(user);
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Python Programming');
    await user.clear(screen.getByLabelText(/Marks per question/));
    await user.type(screen.getByLabelText(/Marks per question/), '2');
    await user.clear(screen.getByLabelText(/Negative marking/));
    await user.type(screen.getByLabelText(/Negative marking/), '0.5');
    await user.clear(screen.getByLabelText(/Maximum attempts/));
    await user.type(screen.getByLabelText(/Maximum attempts/), '3');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));

    await waitFor(() => expect(generateCalls(calls)).toHaveLength(1));
    expect(generateCalls(calls)[0].body).toMatchObject({ subject: 'Python Programming', source: { method: 'topic', topic: 'Lists and tuples' }, marksPerQuestion: 2 });
    expect(await screen.findByText(/1 questions ready for review/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Save draft/ }));
    await screen.findByText('Editor page');
    const save = calls.find((c) => c.path === '/api/teacher/quizzes' && c.method === 'POST')!;
    expect(save.body).toMatchObject({
      jobId: 'job1',
      settings: { title: 'Python basics quiz', subjectName: 'Python Programming', marksPerQuestion: 2, negativeMarking: 0.5, maxAttempts: 3, durationMinutes: null },
    });
    expect(save.body.settings.subjectId).toBeUndefined();
  });

  it('accepts a custom subject typed under "Other…"', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await fillBasics(user);
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Other…');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('Please select a subject')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/Subject name/));
    await user.type(screen.getByLabelText(/Subject name/), 'Django');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    await waitFor(() => expect(generateCalls(calls)[0]?.body.subject).toBe('Django'));
  });

  it('shows the server error when the generation request fails, and keeps the inputs', async () => {
    stubApi({ generate: 'http-error' });
    const user = userEvent.setup();
    renderPage();
    await fillBasics(user);
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Python Programming');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('Couldn’t start generation')).toBeTruthy();
    expect(screen.getAllByText(/AI question generation is not configured/).length).toBeGreaterThan(0);
    expect((screen.getByLabelText(/Subject/) as HTMLSelectElement).value).toBe('name:Python Programming');
    expect((screen.getByLabelText(/Quiz title/) as HTMLInputElement).value).toBe('Python basics quiz');
    expect(screen.getByRole('button', { name: /Generate questions/ })).toBeTruthy();
  });

  it('shows the job error when generation fails on the server', async () => {
    stubApi({ generate: 'job-fails' });
    const user = userEvent.setup();
    renderPage();
    await fillBasics(user);
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Python Programming');
    await user.click(screen.getByRole('button', { name: /Generate questions/ }));
    expect(await screen.findByText('Generation failed')).toBeTruthy();
    expect(screen.getAllByText(/The AI returned invalid questions/).length).toBeGreaterThan(0);
  });
});

describe('SubjectField with saved values', () => {
  afterEach(cleanup);

  it('shows a saved custom subject under "Other…" after the form is reset', async () => {
    const { useForm } = await import('react-hook-form');
    const { act } = await import('@testing-library/react');
    const { SubjectField, DEFAULT_SETTINGS } = await import('@/features/teacher/QuizSettingsFields');
    let reset: (v: typeof DEFAULT_SETTINGS) => void = () => undefined;
    function Harness() {
      const form = useForm({ defaultValues: DEFAULT_SETTINGS });
      reset = form.reset;
      return <SubjectField form={form} lookups={{ classes: [], subjects: [], aiConfigured: true, aiProvider: 'openai' }} />;
    }
    render(<Harness />);
    expect((screen.getByLabelText(/^Subject/) as HTMLSelectElement).value).toBe('');
    act(() => reset({ ...DEFAULT_SETTINGS, subjectName: 'Django' }));
    expect((screen.getByLabelText(/^Subject \*/) as HTMLSelectElement).value).toBe('__other__');
    expect((screen.getByLabelText(/Subject name/) as HTMLInputElement).value).toBe('Django');
    act(() => reset({ ...DEFAULT_SETTINGS, subjectName: 'Python Programming' }));
    expect((screen.getByLabelText(/^Subject/) as HTMLSelectElement).value).toBe('name:Python Programming');
  });
});
