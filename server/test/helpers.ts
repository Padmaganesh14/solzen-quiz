import request from 'supertest';
import { CookieAccessInfo } from 'cookiejar';
import type { Role } from '@portal/shared';
import { createApp } from '../src/app';
import { Class, Enrollment, Institution, Subject, User } from '../src/models';
import { hashPassword } from '../src/services/accounts';

export const app = createApp();
export const PASSWORD = 'TestPassword123';

/** A supertest agent that keeps cookies and sends the CSRF header on every mutating request. */
export async function client() {
  const agent = request.agent(app);
  const res = await agent.get('/api/auth/csrf').expect(200);
  const csrf: string = res.body.data.csrfToken;
  // Like the browser client, read the current CSRF cookie each time (login rotates it).
  const jar = (agent as unknown as { jar: { getCookies: (a: unknown) => Array<{ name: string; value: string }> } }).jar;
  const currentCsrf = () => jar.getCookies(CookieAccessInfo.All).find((c) => c.name === 'tp_csrf')?.value ?? csrf;
  const withCsrf = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('X-CSRF-Token', currentCsrf());
  return {
    agent,
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => withCsrf(agent.post(url)).send(body ?? {}),
    patch: (url: string, body?: object) => withCsrf(agent.patch(url)).send(body ?? {}),
    put: (url: string, body?: object) => withCsrf(agent.put(url)).send(body ?? {}),
    del: (url: string) => withCsrf(agent.delete(url)),
    upload: (url: string, field: string, buf: Buffer, name: string) => withCsrf(agent.post(url)).attach(field, buf, name),
    csrf,
  };
}
export type TestClient = Awaited<ReturnType<typeof client>>;

export async function loginAs(username: string, role: Role, password = PASSWORD) {
  const c = await client();
  await c.post('/api/auth/login', { username, password, role }).expect(200);
  return c;
}

let hashed: string | null = null;
const pw = async () => (hashed ??= await hashPassword(PASSWORD));

/** Two institutions, each with an institution admin, teacher, class, subject and two students. */
export async function seedWorld() {
  const admin = await User.create({ role: 'admin', fullName: 'Admin', username: 'admin', passwordHash: await pw() });
  const make = async (code: string) => {
    const inst = await Institution.create({ name: `Inst ${code}`, code });
    const iid = inst._id;
    const owner = await User.create({ role: 'institution', institutionId: iid, fullName: `${code} office`, username: `${code}.office`, passwordHash: await pw() });
    const subject = await Subject.create({ institutionId: iid, name: 'Mathematics' });
    const teacher = await User.create({ role: 'teacher', institutionId: iid, fullName: `${code} teacher`, username: `${code}.teacher`, passwordHash: await pw(), subjectIds: [subject._id] });
    const otherTeacher = await User.create({ role: 'teacher', institutionId: iid, fullName: `${code} teacher2`, username: `${code}.teacher2`, passwordHash: await pw() });
    const klass = await Class.create({ institutionId: iid, name: `${code} Grade 9`, subjectIds: [subject._id], teacherIds: [teacher._id] });
    const otherClass = await Class.create({ institutionId: iid, name: `${code} Grade 10`, teacherIds: [otherTeacher._id] });
    const s1 = await User.create({ role: 'student', institutionId: iid, fullName: `${code} student1`, username: `${code}.s1`, passwordHash: await pw() });
    const s2 = await User.create({ role: 'student', institutionId: iid, fullName: `${code} student2`, username: `${code}.s2`, passwordHash: await pw() });
    const s3 = await User.create({ role: 'student', institutionId: iid, fullName: `${code} student3`, username: `${code}.s3`, passwordHash: await pw() });
    await Enrollment.create([
      { institutionId: iid, classId: klass._id, studentId: s1._id },
      { institutionId: iid, classId: klass._id, studentId: s2._id },
      { institutionId: iid, classId: otherClass._id, studentId: s3._id },
    ]);
    return { inst, owner, subject, teacher, otherTeacher, klass, otherClass, students: [s1, s2], outsider: s3 };
  };
  return { admin, a: await make('alpha'), b: await make('beta') };
}
