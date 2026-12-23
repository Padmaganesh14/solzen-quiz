import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizBuilderPage } from '@/features/teacher/QuizBuilderPage';

type Call = { method: string; path: string; body: any };
type Lookups = { classes: Array<{ id: string; name: string; subjectIds: string[]; studentCount: number }>; subjects: Array<{ id: string; name: string; mine?: boolean }> };

/**
 * Stubs `fetch` with the API's `{ data }` / `{ error }` envelope. By default the institution has
 * no subjects and no classes: the case in which nothing can be suggested and the teacher is asked.
 */
function stubApi(opts: { generate?: 'ok' | 'http-error' | 'job-fails'; lookups?: Partial<Lookups> } = {}) {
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
      if (url.pathname === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [], aiConfigured: true, aiProvider: 'openai', ...opts.lookups } });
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
const composer = () => screen.getByLabelText('Topic or teaching material');
const generate = () => screen.getByRole('button', { name: /Generate questions/ });

async function openDetails(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByLabelText(/Quiz title/)) await user.click(screen.getByRole('button', { name: 'Edit' }));
}
async function chooseSubject(user: ReturnType<typeof userEvent.setup>, name = 'Python Programming') {
  await openDetails(user);
  await waitFor(() => expect(screen.getByRole('option', { name })).toBeTruthy());
  await user.selectOptions(screen.getByLabelText(/Subject/), name);
}

describe('Quiz composer', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks for a source first and focuses the composer', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(generate());
    expect(await screen.findByText('Attach your teaching material, or describe a topic for the quiz')).toBeTruthy();
    expect(document.activeElement).toBe(composer());
    expect(generateCalls(calls)).toHaveLength(0);
  });

  it('suggests the title from the topic and never invents a subject', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'lists and tuples');
    const titleChip = screen.getAllByRole('button', { name: /Title/ })[0];
    expect(titleChip.textContent).toContain('Lists and tuples');
    expect(screen.getAllByRole('button', { name: /Subject/ })[0].textContent).toContain('Choose');
  });

  it('blocks generation with a clear message and focuses Subject when it is missing', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists and tuples');
    await user.click(generate());
    expect(await screen.findByText('Please select a subject')).toBeTruthy();
    expect(screen.queryByText(/Too small/)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Subject/)));
    expect(generateCalls(calls)).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Python Programming');
    await waitFor(() => expect(screen.queryByText('Please select a subject')).toBeNull());
  });

  it('offers Python Programming even when the institution has no subjects', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPage();
    await openDetails(user);
    const subject = screen.getByLabelText(/Subject/) as HTMLSelectElement;
    await waitFor(() => expect(within(subject).getByRole('option', { name: 'Python Programming' })).toBeTruthy());
  });

  it('suggests the teacher’s only subject', async () => {
    stubApi({ lookups: { subjects: [{ id: '64b000000000000000000011', name: 'Mathematics', mine: true }, { id: '64b000000000000000000012', name: 'Science' }] } });
    renderPage();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Subject/ })[0].textContent).toContain('Mathematics'));
    expect(screen.getByText(/your subject/)).toBeTruthy();
  });

  it('sends the topic and the three settings, keeps them through save and remembers them', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists and tuples');
    await chooseSubject(user);
    await user.selectOptions(screen.getByLabelText('Time to solve'), '30');
    await user.selectOptions(screen.getByLabelText('Maximum attempts'), '2');
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await user.clear(screen.getByLabelText(/Marks per question/));
    await user.type(screen.getByLabelText(/Marks per question/), '2');
    await user.click(generate());
    await waitFor(() => expect(generateCalls(calls)).toHaveLength(1));
    const body = generateCalls(calls)[0].body;
    expect(body).toMatchObject({ subject: 'Python Programming', source: { method: 'topic', topic: 'Lists and tuples' }, questionCount: 10, marksPerQuestion: 2, difficulty: 'Mixed' });
    expect(await screen.findByText(/1 questions ready for review/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Save draft/ }));
    await screen.findByText('Editor page');
    const saved = calls.find((c) => c.path === '/api/teacher/quizzes' && c.method === 'POST')!.body;
    expect(saved.jobId).toBe('job1');
    expect(saved.settings).toMatchObject({ title: 'Lists and tuples', subjectName: 'Python Programming', durationMinutes: 30, maxAttempts: 2, marksPerQuestion: 2 });
    expect(JSON.parse(localStorage.getItem('solzen.teacher.quizPrefs')!)).toEqual({ durationMinutes: 30, maxAttempts: 2 });
    const plan = JSON.parse(sessionStorage.getItem('solzen.teacher.assignPlan.quiz1')!);
    expect(new Date(plan.dueAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('starts from the remembered time limit and attempts', async () => {
    localStorage.setItem('solzen.teacher.quizPrefs', JSON.stringify({ durationMinutes: 45, maxAttempts: 3 }));
    stubApi();
    renderPage();
    expect((screen.getByLabelText('Time to solve') as HTMLSelectElement).value).toBe('45');
    expect((screen.getByLabelText('Maximum attempts') as HTMLSelectElement).value).toBe('3');
  });

  it('accepts a custom number of attempts up to 20 and rejects more', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists and tuples');
    await chooseSubject(user);
    await user.selectOptions(screen.getByLabelText('Maximum attempts'), 'custom');
    const custom = screen.getByLabelText('Attempts');
    await user.clear(custom);
    await user.type(custom, '25');
    await user.click(generate());
    expect(await screen.findByText(/Allow at most 20 attempts/)).toBeTruthy();
    expect(generateCalls(calls)).toHaveLength(0);
    expect(screen.queryByRole('option', { name: /Unlimited/ })).toBeNull();
  });

  it('treats each line as a topic', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists{Enter}Tuples');
    expect(screen.getByText(/Each line is a topic: 2 topics/)).toBeTruthy();
    await chooseSubject(user);
    await user.click(generate());
    await waitFor(() => expect(generateCalls(calls)).toHaveLength(1));
    expect(generateCalls(calls)[0].body.source).toEqual({ method: 'topics', distribution: 'even', topics: [{ name: 'Lists', weight: 1 }, { name: 'Tuples', weight: 1 }] });
  });

  it('warns about a deadline in the past', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPage();
    const date = screen.getByLabelText('Deadline date');
    await user.clear(date);
    await user.type(date, '2020-01-01');
    expect(await screen.findByText('The deadline must be in the future')).toBeTruthy();
  });

  it('picks the only class automatically and asks when there are several', async () => {
    stubApi({ lookups: { classes: [{ id: 'c1', name: 'Grade 9 – A', subjectIds: [], studentCount: 4 }] } });
    renderPage();
    expect(await screen.findByText(/Will be assigned to Grade 9 – A, your only class/)).toBeTruthy();
    expect(screen.queryByLabelText('Class')).toBeNull();
    cleanup();
    vi.unstubAllGlobals();
    stubApi({ lookups: { classes: [{ id: 'c1', name: 'Grade 9 – A', subjectIds: [], studentCount: 4 }, { id: 'c2', name: 'Grade 10 – A', subjectIds: [], studentCount: 5 }] } });
    renderPage();
    const select = (await screen.findByLabelText('Class')) as HTMLSelectElement;
    expect(within(select).getByRole('option', { name: /Grade 10 – A · 5 students/ })).toBeTruthy();
  });

  it('accepts a custom subject typed under "Other…"', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Views and templates');
    await openDetails(user);
    await waitFor(() => expect(screen.getByRole('option', { name: 'Other…' })).toBeTruthy());
    await user.selectOptions(screen.getByLabelText(/Subject/), 'Other…');
    await user.click(generate());
    expect(await screen.findByText('Please select a subject')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Subject name/)));
    await user.type(screen.getByLabelText(/Subject name/), 'Django');
    await user.click(generate());
    await waitFor(() => expect(generateCalls(calls)).toHaveLength(1));
    expect(generateCalls(calls)[0].body.subject).toBe('Django');
  });

  it('shows the server error when the generation request fails, and keeps the inputs', async () => {
    stubApi({ generate: 'http-error' });
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists and tuples');
    await chooseSubject(user);
    await user.click(generate());
    expect(await screen.findByText('Couldn’t start generation')).toBeTruthy();
    expect(screen.getAllByText(/AI question generation is not configured/).length).toBeGreaterThan(0);
    expect((screen.getByLabelText(/Subject/) as HTMLSelectElement).value).toBe('name:Python Programming');
    expect((composer() as HTMLTextAreaElement).value).toBe('Lists and tuples');
    expect(generate()).toBeTruthy();
  });

  it('shows the job error when generation fails on the server', async () => {
    stubApi({ generate: 'job-fails' });
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists and tuples');
    await chooseSubject(user);
    await user.click(generate());
    expect(await screen.findByText('Generation failed')).toBeTruthy();
    expect(screen.getAllByText(/The AI returned invalid questions/).length).toBeGreaterThan(0);
  });

  it('keeps writing questions manually available', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.type(composer(), 'Lists and tuples');
    await chooseSubject(user);
    await user.click(screen.getByRole('button', { name: /Write questions manually/ }));
    await screen.findByText('Editor page');
    expect(calls.find((c) => c.path === '/api/teacher/quizzes' && c.method === 'POST')!.body.settings).toMatchObject({ title: 'Lists and tuples', subjectName: 'Python Programming' });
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
