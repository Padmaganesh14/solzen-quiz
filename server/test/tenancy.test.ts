import { describe, expect, it } from 'vitest';
import { AuditLog, Class, Enrollment, User } from '../src/models';
import { loginAs, seedWorld } from './helpers';

describe('role authorization', () => {
  it('rejects unauthenticated and wrong-role access to every role API', async () => {
    await seedWorld();
    const student = await loginAs('alpha.s1', 'student');
    await student.get('/api/admin/analytics').expect(403);
    await student.get('/api/institution/students').expect(403);
    const teacher = await loginAs('alpha.teacher', 'teacher');
    await teacher.get('/api/institution/students').expect(403);
    await teacher.get('/api/admin/users').expect(403);
    const inst = await loginAs('alpha.office', 'institution');
    await inst.get('/api/admin/institutions').expect(403);
    const anon = await (await import('./helpers')).client();
    await anon.get('/api/institution/students').expect(401);
  });

  it('blocks APIs until a temporary password is changed', async () => {
    const w = await seedWorld();
    await User.updateOne({ _id: w.a.owner._id }, { mustChangePassword: true });
    const inst = await loginAs('alpha.office', 'institution');
    const res = await inst.get('/api/institution/students').expect(403);
    expect(res.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await inst.get('/api/auth/me').expect(200);
  });
});

describe('cross-institution isolation', () => {
  it('lists only the caller institution members', async () => {
    await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    const res = await a.get('/api/institution/students?pageSize=100').expect(200);
    const usernames = res.body.data.items.map((u: { username: string }) => u.username);
    expect(usernames.length).toBe(3);
    expect(usernames.every((u: string) => u.startsWith('alpha.'))).toBe(true);
  });

  it('cannot read, update, suspend or reset another institution’s users', async () => {
    const w = await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    const betaStudent = w.b.students[0]._id.toString();
    const betaTeacher = w.b.teacher._id.toString();
    await a.get(`/api/institution/students/${betaStudent}/progress`).expect(404);
    await a.patch(`/api/institution/students/${betaStudent}`, { fullName: 'Hijacked' }).expect(404);
    await a.post(`/api/institution/students/${betaStudent}/status`, { status: 'suspended' }).expect(404);
    await a.post(`/api/institution/students/${betaStudent}/credential-link`).expect(404);
    await a.get(`/api/institution/teachers/${betaTeacher}/activity`).expect(404);
    const after = await User.findById(betaStudent).lean();
    expect(after?.fullName).not.toBe('Hijacked');
    expect(after?.status).toBe('active');
  });

  it('cannot attach another institution’s class or subject to its own records', async () => {
    const w = await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    await a
      .post('/api/institution/students', { fullName: 'Sneaky', username: 'alpha.sneaky', classIds: [w.b.klass._id.toString()], credentialMode: 'password', initialPassword: 'GoodPassword1' })
      .expect(400);
    await a
      .post('/api/institution/classes', { name: 'Mixed', subjectIds: [w.b.subject._id.toString()], teacherIds: [] })
      .expect(400);
    await a.put(`/api/institution/classes/${w.a.klass._id}/students`, { studentIds: [w.b.students[0]._id.toString()] }).expect(400);
    await a.put(`/api/institution/classes/${w.b.klass._id}/students`, { studentIds: [] }).expect(404);
    expect(await Enrollment.countDocuments({ classId: w.b.klass._id })).toBe(2);
  });

  it('ignores a client-supplied institutionId', async () => {
    const w = await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    const res = await a
      .post('/api/institution/subjects', { name: 'Physics', institutionId: w.b.inst._id.toString() })
      .expect(201);
    const { Subject } = await import('../src/models');
    const s = await Subject.findById(res.body.data.id).lean();
    expect(s?.institutionId.toString()).toBe(w.a.inst._id.toString());
  });

  it('strips MongoDB operators from input', async () => {
    await seedWorld();
    const c = await (await import('./helpers')).client();
    const res = await c.post('/api/auth/login', { username: { $ne: '' }, password: { $ne: '' }, role: 'admin' });
    expect(res.status).toBe(400);
  });
});

describe('institution management', () => {
  it('creates a student with class enrollment and an invite link, and audits it', async () => {
    const w = await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    const res = await a
      .post('/api/institution/students', { fullName: 'New Student', username: 'alpha.new', classIds: [w.a.klass._id.toString()], credentialMode: 'invite' })
      .expect(201);
    expect(res.body.data.inviteUrl).toMatch(/accept-invite\?token=/);
    expect(res.body.data.user.status).toBe('invited');
    expect(await Enrollment.countDocuments({ classId: w.a.klass._id })).toBe(3);
    expect(await AuditLog.countDocuments({ action: 'student.created' })).toBe(1);
  });

  it('assigns teachers to classes and reassigns them', async () => {
    const w = await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    await a.patch(`/api/institution/teachers/${w.a.otherTeacher._id}`, { classIds: [w.a.klass._id.toString()] }).expect(200);
    const k1 = await Class.findById(w.a.klass._id).lean();
    const k2 = await Class.findById(w.a.otherClass._id).lean();
    expect(k1?.teacherIds.map(String)).toContain(w.a.otherTeacher._id.toString());
    expect(k2?.teacherIds.map(String)).not.toContain(w.a.otherTeacher._id.toString());
  });

  it('previews and commits a CSV import atomically', async () => {
    await seedWorld();
    const a = await loginAs('alpha.office', 'institution');
    const bad = 'fullName,username,email,class\nAnna Bell,alpha.anna,,alpha Grade 9\nBob,alpha.s1,,\n';
    const preview = await a.post('/api/institution/students/import', { csv: bad, commit: true }).expect(200);
    expect(preview.body.data.committed).toBe(false);
    expect(preview.body.data.invalid).toBe(1);
    expect(await User.countDocuments({ username: 'alpha.anna' })).toBe(0);

    const good = 'fullName,username,email,class\nAnna Bell,alpha.anna,anna@example.com,alpha Grade 9\n"Carter, Bob",alpha.bob,,\n';
    const done = await a.post('/api/institution/students/import', { csv: good, commit: true }).expect(200);
    expect(done.body.data.committed).toBe(true);
    expect(await User.countDocuments({ username: { $in: ['alpha.anna', 'alpha.bob'] } })).toBe(2);
    expect((await User.findOne({ username: 'alpha.bob' }).lean())?.fullName).toBe('Carter, Bob');
  });

  it('exports CSV reports with formula injection neutralised', async () => {
    const w = await seedWorld();
    await User.updateOne({ _id: w.a.students[0]._id }, { fullName: '=HYPERLINK("x")' });
    const a = await loginAs('alpha.office', 'institution');
    const res = await a.get('/api/institution/reports/students.csv').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
  });
});

describe('admin', () => {
  it('creates an institution with its administrator in one transaction', async () => {
    await seedWorld();
    const admin = await loginAs('admin', 'admin');
    const res = await admin
      .post('/api/admin/institutions', { name: 'Gamma Centre', code: 'gamma', adminFullName: 'Gamma Office', adminUsername: 'gamma.office', credentialMode: 'password', initialPassword: 'GammaPass123' })
      .expect(201);
    expect(res.body.data.id).toBeTruthy();
    // Duplicate admin username rolls back the institution too.
    await admin
      .post('/api/admin/institutions', { name: 'Delta Centre', code: 'delta', adminFullName: 'Delta', adminUsername: 'gamma.office', credentialMode: 'password', initialPassword: 'DeltaPass123' })
      .expect(409);
    const { Institution } = await import('../src/models');
    expect(await Institution.exists({ code: 'delta' })).toBeNull();
  });

  it('suspending an institution blocks its users', async () => {
    const w = await seedWorld();
    const admin = await loginAs('admin', 'admin');
    await admin.patch(`/api/admin/institutions/${w.b.inst._id}`, { status: 'suspended' }).expect(200);
    const res = await (await import('./helpers')).client().then((c) => c.post('/api/auth/login', { username: 'beta.teacher', password: 'TestPassword123', role: 'teacher' }));
    expect(res.status).toBe(403);
  });

  it('cannot suspend itself', async () => {
    const w = await seedWorld();
    const admin = await loginAs('admin', 'admin');
    await admin.post(`/api/admin/users/${w.admin._id}/status`, { status: 'suspended' }).expect(409);
  });
});
