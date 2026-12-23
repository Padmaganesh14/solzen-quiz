import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/lib/auth';
import StudentRoutes from '@/features/student/routes';
import { StudentShell } from '@/features/student/shell/StudentShell';

const session = { id: 'u1', fullName: 'Ganesh Kumar', username: 'ganesh2007', role: 'student', institutionName: 'Ganesh Institution', gamificationEnabled: true, mustChangePassword: false };
const full = {
  user: { id: 'u1', fullName: 'Ganesh Kumar', username: 'ganesh2007', email: 'ganesh@example.test', role: 'student', status: 'active', institutionId: 'inst-secret-id', subjectIds: ['subject-id'], lastLoginAt: '2026-12-23T05:30:00.000Z', createdAt: '2026-06-01T05:30:00.000Z' },
  classes: ['GRADE 11'],
  subjects: ['C Programming', 'Operating Systems'],
};

function open(profile: unknown, failures = 0) {
  let left = failures;
  const methods: string[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const p = new URL(input, 'http://localhost').pathname;
    methods.push(init.method ?? 'GET');
    if (p === '/api/auth/me') return json(200, { data: { user: session } });
    if (p === '/api/student/profile/photo') return new Response(null, { status: 204 });
    if (p === '/api/student/profile') return left-- > 0 ? json(500, { error: { code: 'INTERNAL', message: 'The server had a problem' } }) : json(200, { data: profile });
    return json(404, { error: { code: 'NOT_FOUND', message: p } });
  }));
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/student/profile']}>
          <Routes>
            <Route path="/student/*" element={<StudentRoutes />} />
            <Route path="/change-password" element={<p>Change password page</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...view, methods };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Student profile', () => {
  it('shows the details the API returns, grouped into sections', async () => {
    const { container } = open(full);
    const personal = within(await screen.findByRole('region', { name: 'Personal information' }));
    for (const t of ['Ganesh Kumar', 'ganesh2007', 'ganesh@example.test', 'Last sign-in']) expect(personal.getByText(t)).toBeTruthy();
    const academic = within(screen.getByRole('region', { name: 'Academic information' }));
    for (const t of ['Ganesh Institution', 'Class', 'GRADE 11', 'Enrolled subjects (2)', 'C Programming', 'Operating Systems']) expect(academic.getByText(t)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Account security' })).getByText(/^Account created/)).toBeTruthy();
    const header = within(screen.getByRole('region', { name: 'Student' }));
    expect(header.getByRole('heading', { level: 1, name: 'Ganesh Kumar' })).toBeTruthy();
    for (const t of ['GK', '@ganesh2007', 'Student', 'Active']) expect(header.getByText(t)).toBeTruthy();
    // Internal ids stay out of the page.
    expect(container.innerHTML).not.toMatch(/inst-secret-id|subject-id/);
  });

  it('says so when a detail is missing, and leaves out what the API does not have', async () => {
    open({ user: { fullName: 'Nila New', username: 'nila', status: 'active' }, classes: [], subjects: [] });
    for (const t of ['Not on file', 'Not in a class yet', 'No subjects yet']) expect(await screen.findByText(t)).toBeTruthy();
    for (const t of [/last sign-in/i, /account created/i, /phone/i, /academic year/i, /assigned teacher/i, /notification/i]) expect(screen.queryByText(t)).toBeNull();
  });

  it('keeps the details read only and keeps the change-password link', async () => {
    const { methods } = open(full);
    const link = await screen.findByRole('link', { name: 'Change password' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(methods.every((m) => m === 'GET')).toBe(true);
    await userEvent.setup().click(link);
    expect(screen.getByText('Change password page')).toBeTruthy();
  });

  it('keeps the header and offers a retry when the details fail to load', async () => {
    open(full, 1);
    expect(await screen.findByText('The server had a problem')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Ganesh Kumar' })).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('ganesh@example.test')).toBeTruthy();
  });
});

describe('Student profile photo', () => {
  const jpg = (name = 'me.jpg', size = 2000, type = 'image/jpeg') => new File([new Uint8Array(size)], name, { type });

  /** A small stand-in for the photo endpoints, with the header and sidebar around the page. */
  function openWithPhoto(start: string | null) {
    const server = { photo: start, failNext: false, calls: [] as string[] };
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    document.cookie = 'tp_csrf=token';
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }));
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input, 'http://localhost').pathname;
      const method = init.method ?? 'GET';
      if (p === '/api/auth/me') return json(200, { data: { user: session } });
      if (p === '/api/student/profile') return json(200, { data: full });
      if (p === '/api/student/profile/photo') {
        if (method === 'GET') {
          const photo = server.photo;
          if (!photo) return new Response(null, { status: 204 });
          // jsdom's FileReader reads only jsdom's own Blob, which Node's Response does not return.
          return { ok: true, status: 200, blob: async () => new Blob([photo], { type: 'image/jpeg' }) } as Response;
        }
        server.calls.push(method);
        if (server.failNext) {
          server.failNext = false;
          return json(503, { error: { code: 'NOT_CONFIGURED', message: 'Storage is unavailable.' } });
        }
        if (method === 'PUT') expect((init.body as FormData).get('photo')).toBeInstanceOf(File);
        server.photo = method === 'PUT' ? 'NEW' : null;
        return json(200, { data: { success: true } });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: p } });
    }));
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthProvider>
          <MemoryRouter initialEntries={['/student/profile']}>
            <Routes><Route element={<StudentShell />}><Route path="/student/*" element={<StudentRoutes />} /></Route></Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );
    const pictures = () => [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    const choose = async (file: File) => fireEvent.change(await screen.findByLabelText('Profile photo file'), { target: { files: [file] } });
    return { server, pictures, choose, container, user: userEvent.setup() };
  }
  const OLD = `data:image/jpeg;base64,${btoa('OLD')}`;
  const NEW = `data:image/jpeg;base64,${btoa('NEW')}`;

  it('shows initials everywhere until a photo is added', async () => {
    const { pictures } = openWithPhoto(null);
    expect(await screen.findByRole('button', { name: 'Add photo' })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('GK')).toHaveLength(3)); // sidebar, header, profile
    expect(pictures()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
  });

  it('previews without sending anything, and Cancel keeps the existing photo', async () => {
    const { server, pictures, choose, user } = openWithPhoto('OLD');
    await waitFor(() => expect(pictures()).toEqual([OLD, OLD, OLD]));
    await choose(jpg());
    expect(pictures()).toEqual([OLD, OLD, 'blob:preview']);
    expect(screen.getByRole('status').textContent).toMatch(/preview only/i);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(pictures()).toEqual([OLD, OLD, OLD]);
    expect(server.calls).toEqual([]);
  });

  it('saves a replacement and updates the header, sidebar and profile together', async () => {
    const { server, pictures, choose, user, container } = openWithPhoto('OLD');
    await waitFor(() => expect(pictures()).toHaveLength(3));
    await choose(jpg());
    await user.click(screen.getByRole('button', { name: 'Save photo' }));
    expect(await screen.findByText('Photo saved.')).toBeTruthy();
    expect(pictures()).toEqual([NEW, NEW, NEW]);
    expect(server.calls).toEqual(['PUT']);
    expect(container.innerHTML).not.toContain('/profile/photo'); // no link to the file in the page
  });

  it('explains a failed save, keeps the existing photo and allows another try', async () => {
    const { server, pictures, choose, user } = openWithPhoto('OLD');
    await waitFor(() => expect(pictures()).toHaveLength(3));
    await choose(jpg());
    server.failNext = true;
    await user.click(screen.getByRole('button', { name: 'Save photo' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/not saved.*Storage is unavailable/);
    expect(pictures()).toEqual([OLD, OLD, 'blob:preview']);
    await user.click(screen.getByRole('button', { name: 'Save photo' }));
    expect(await screen.findByText('Photo saved.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks before removing, reports a failure, then goes back to initials', async () => {
    const { server, pictures, user } = openWithPhoto('OLD');
    await user.click(await screen.findByRole('button', { name: 'Remove photo' }));
    await user.click(screen.getByRole('button', { name: 'Keep photo' }));
    expect(server.calls).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Remove photo' }));
    server.failNext = true;
    await user.click(screen.getByRole('button', { name: 'Yes, remove' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/not removed/);
    expect(pictures()).toEqual([OLD, OLD, OLD]);
    await user.click(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByText('Photo removed.')).toBeTruthy();
    expect(pictures()).toEqual([]);
    expect(screen.getAllByText('GK')).toHaveLength(3);
  });

  it('refuses the wrong type, an empty file and anything over 5 MB', async () => {
    const { server, choose } = openWithPhoto(null);
    for (const [file, text] of [
      [jpg('me.gif', 100, 'image/gif'), /JPG, PNG or WEBP/],
      [jpg('me.heic', 100, 'image/heic'), /JPG, PNG or WEBP/],
      [jpg('me.jpg', 0), /empty/],
      [jpg('me.jpg', 5 * 1024 * 1024 + 1), /up to 5 MB/],
    ] as const) {
      await choose(file);
      expect((await screen.findByRole('alert')).textContent).toMatch(text);
      expect(screen.queryByRole('button', { name: 'Save photo' })).toBeNull();
    }
    expect(server.calls).toEqual([]);
  });
});
