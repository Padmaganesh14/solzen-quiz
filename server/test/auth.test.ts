import { describe, expect, it } from 'vitest';
import { AuthToken, Institution, User } from '../src/models';
import { issueAuthToken } from '../src/services/accounts';
import request from 'supertest';
import { app, client, loginAs, PASSWORD, seedWorld } from './helpers';

describe('authentication', () => {
  it('logs in with the matching role and returns the session user', async () => {
    await seedWorld();
    const c = await client();
    const res = await c.post('/api/auth/login', { username: 'alpha.teacher', password: PASSWORD, role: 'teacher' }).expect(200);
    expect(res.body.data.user.role).toBe('teacher');
    expect((res.headers['set-cookie'] as unknown as string[]).join(';')).toMatch(/tp_at=.*HttpOnly/i);
    const me = await c.get('/api/auth/me').expect(200);
    expect(me.body.data.user.username).toBe('alpha.teacher');
  });

  it.each([
    ['alpha.s1', 'student'],
    ['alpha.teacher', 'teacher'],
    ['alpha.office', 'institution'],
    ['admin', 'admin'],
  ])('signs %s in without a role and returns the account role %s', async (username, role) => {
    await seedWorld();
    const c = await client();
    const res = await c.post('/api/auth/login', { username, password: PASSWORD }).expect(200);
    expect(res.body.data.user.role).toBe(role);
    const areas = { student: '/api/student/overview', teacher: '/api/teacher/overview', institution: '/api/institution/overview', admin: '/api/admin/analytics' };
    for (const [area, url] of Object.entries(areas)) await c.get(url).expect(area === role ? 200 : 403);
  });

  it('gives the same error for a wrong password and an unknown username, without mentioning a role', async () => {
    await seedWorld();
    const c = await client();
    const wrong = await c.post('/api/auth/login', { username: 'alpha.teacher', password: 'wrong-password-1' }).expect(401);
    const unknown = await c.post('/api/auth/login', { username: 'nobody.here', password: 'wrong-password-1' }).expect(401);
    expect(wrong.body.error.message).toBe('Invalid username or password');
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
  });

  it('rejects a role that does not match the account with the generic error', async () => {
    await seedWorld();
    const c = await client();
    const res = await c.post('/api/auth/login', { username: 'alpha.teacher', password: PASSWORD, role: 'admin' }).expect(401);
    expect(res.body.error.message).toMatch(/invalid username, password or role/i);
  });

  it('rejects wrong passwords and locks after repeated failures', async () => {
    await seedWorld();
    const c = await client();
    for (let i = 0; i < 5; i++) {
      await c.post('/api/auth/login', { username: 'alpha.s1', password: 'wrong-password-1', role: 'student' }).expect(401);
    }
    const locked = await c.post('/api/auth/login', { username: 'alpha.s1', password: PASSWORD, role: 'student' }).expect(423);
    // The client gets the exact wait time so it can show a countdown.
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(14 * 60);
    expect(locked.body.error.details.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
  });

  it('requires a CSRF token for state-changing requests', async () => {
    await seedWorld();
    const c = await client();
    await c.agent.post('/api/auth/login').send({ username: 'admin', password: PASSWORD, role: 'admin' }).expect(403);
  });

  it('blocks suspended users and users of suspended institutions', async () => {
    const w = await seedWorld();
    await User.updateOne({ _id: w.a.students[0]._id }, { status: 'suspended' });
    await (await client()).post('/api/auth/login', { username: 'alpha.s1', password: PASSWORD, role: 'student' }).expect(403);

    const teacher = await loginAs('beta.teacher', 'teacher');
    await Institution.updateOne({ _id: w.b.inst._id }, { status: 'suspended' });
    // Existing sessions lose access immediately.
    await teacher.get('/api/auth/me').expect(403);
  });

  it('rotates refresh tokens and revokes the family when an old token is replayed', async () => {
    await seedWorld();
    const c = await client();
    const login = await c.post('/api/auth/login', { username: 'alpha.s1', password: PASSWORD, role: 'student' }).expect(200);
    const originalRt = (login.headers['set-cookie'] as unknown as string[]).find((s: string) => s.startsWith('tp_rt='))!.split(';')[0];
    await c.post('/api/auth/refresh').expect(200);
    await c.post('/api/auth/refresh').expect(200);

    // An attacker replays the original, already-rotated refresh token.
    await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${originalRt}; tp_csrf=replayed-csrf-value`)
      .set('X-CSRF-Token', 'replayed-csrf-value')
      .expect(401);
    // The whole family is revoked, so the legitimate session must sign in again too.
    await c.post('/api/auth/refresh').expect(401);
  });

  it('logout ends the session', async () => {
    await seedWorld();
    const c = await loginAs('alpha.s1', 'student');
    await c.post('/api/auth/logout').expect(200);
    await c.get('/api/auth/me').expect(401);
    await c.post('/api/auth/refresh').expect(401);
  });

  it('accepts an invitation once and activates the account', async () => {
    const w = await seedWorld();
    const invited = await User.create({ role: 'student', institutionId: w.a.inst._id, fullName: 'New Kid', username: 'new.kid', status: 'invited' });
    const link = await issueAuthToken(invited._id, 'invite');
    const token = new URL(link).searchParams.get('token')!;
    const c = await client();
    await c.post('/api/auth/accept-invite', { token, password: 'BrandNewPass1', confirmPassword: 'BrandNewPass1' }).expect(200);
    await c.post('/api/auth/accept-invite', { token, password: 'BrandNewPass1', confirmPassword: 'BrandNewPass1' }).expect(400);
    await c.post('/api/auth/login', { username: 'new.kid', password: 'BrandNewPass1', role: 'student' }).expect(200);
    expect(await AuthToken.countDocuments({ usedAt: null })).toBe(0);
  });

  it('forgot-password responds identically for unknown usernames', async () => {
    await seedWorld();
    const c = await client();
    const a = await c.post('/api/auth/forgot-password', { username: 'nobody.here' }).expect(200);
    const b = await c.post('/api/auth/forgot-password', { username: 'alpha.s1' }).expect(200);
    expect(a.body).toEqual(b.body);
  });

  it('never exposes password hashes', async () => {
    await seedWorld();
    const c = await loginAs('admin', 'admin');
    const me = await c.get('/api/auth/me').expect(200);
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|argon2/);
  });
});
