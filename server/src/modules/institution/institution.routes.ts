import { Router, type Request } from 'express';
import mongoose, { Types } from 'mongoose';
import { z } from 'zod';
import { DEFAULT_TIMEZONE, classSchema, createMemberSchema, gamificationSettingsSchema, listQuerySchema, objectIdSchema, passwordSchema, subjectSchema, updateMemberSchema, usernameSchema } from '@portal/shared';
import { badRequest, conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { ah, ok } from '../../lib/http';
import { guard, tenantOf } from '../../middleware/auth';
import { idParam, queryOf, validate } from '../../middleware/common';
import { Class, Enrollment, GenerationJob, Institution, Quiz, QuizAssignment, Subject, User } from '../../models';
import { provisionUser, publicUser } from '../../services/accounts';
import { aggregateSummaries, attachNames, bestAttempts, recentActivity, studentSummaries } from '../../services/analytics';
import { audit } from '../../services/audit';
import { parseCsv, toCsv } from '../../services/csv';
import { createMember, issueCredentialLink, listMembers, setMemberStatus, updateMember, withClasses, type MemberRole } from '../../services/members';
import { studentProgress } from '../../services/progress';
import { groupMastery } from '../../services/learning';

export const institutionRouter = Router();
institutionRouter.use(...guard('institution'));

/* --------------------------------- Overview ---------------------------------- */

institutionRouter.get(
  '/overview',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const [students, teachers, classes, assignments, summaries, activity, institution] = await Promise.all([
      User.countDocuments({ institutionId, role: 'student', status: { $ne: 'suspended' } }),
      User.countDocuments({ institutionId, role: 'teacher', status: { $ne: 'suspended' } }),
      Class.countDocuments({ institutionId, status: 'active' }),
      QuizAssignment.countDocuments({ institutionId }),
      studentSummaries(institutionId),
      recentActivity({ institutionId, actorRole: { $in: ['teacher', 'student', 'institution'] } }, 12),
      Institution.findById(institutionId).select('name').lean(),
    ]);
    const agg = aggregateSummaries(summaries);
    ok(res, {
      institutionName: institution?.name,
      counts: { students, teachers, classes, assignments },
      completionRate: agg.completionRate,
      averageScore: agg.averageScore,
      needsAttention: (await attachNames(agg.needsAttention)).slice(0, 10),
      activity,
    });
  }),
);

/* --------------------------- Students and teachers --------------------------- */

function memberRoutes(path: 'students' | 'teachers', role: MemberRole) {
  const label = role === 'student' ? 'student' : 'teacher';

  institutionRouter.get(
    `/${path}`,
    validate(listQuerySchema, 'query'),
    ah(async (req, res) => {
      const { institutionId } = tenantOf(req);
      const result = await listMembers(institutionId, [role], queryOf(req, listQuerySchema));
      ok(res, { ...result, items: await withClasses(institutionId, result.items) });
    }),
  );

  institutionRouter.post(
    `/${path}`,
    validate(createMemberSchema),
    ah(async (req, res) => {
      const ctx = tenantOf(req);
      const result = await createMember(ctx.institutionId, role, req.body, ctx.userId);
      await audit(req, { action: `${label}.created`, targetType: 'User', targetId: result.user._id, summary: `Created ${label} ${result.user.fullName} (${result.user.username})` });
      ok(res, { user: publicUser(result.user), inviteUrl: result.inviteUrl, emailed: result.emailed }, 201);
    }),
  );

  institutionRouter.patch(
    `/${path}/:id`,
    validate(updateMemberSchema),
    ah(async (req, res) => {
      const ctx = tenantOf(req);
      const user = await updateMember(ctx.institutionId, idParam(req), role, req.body);
      await audit(req, { action: `${label}.updated`, targetType: 'User', targetId: user._id, summary: `Updated ${label} ${user.fullName}`, metadata: { fields: Object.keys(req.body) } });
      ok(res, { user: publicUser(user) });
    }),
  );

  institutionRouter.post(
    `/${path}/:id/status`,
    validate(z.object({ status: z.enum(['active', 'suspended']) })),
    ah(async (req, res) => {
      const ctx = tenantOf(req);
      const user = await setMemberStatus({ _id: idParam(req), institutionId: ctx.institutionId, role }, req.body.status);
      await audit(req, { action: `${label}.${req.body.status === 'suspended' ? 'suspended' : 'activated'}`, targetType: 'User', targetId: user._id, summary: `${req.body.status === 'suspended' ? 'Suspended' : 'Activated'} ${label} ${user.fullName}` });
      ok(res, { user: publicUser(user) });
    }),
  );

  institutionRouter.post(
    `/${path}/:id/credential-link`,
    ah(async (req, res) => {
      const ctx = tenantOf(req);
      const id = idParam(req);
      const result = await issueCredentialLink({ _id: id, institutionId: ctx.institutionId, role }, ctx.userId);
      await audit(req, { action: `${label}.credentials_reset`, targetType: 'User', targetId: id, summary: `Issued ${result.type} link for a ${label}` });
      ok(res, result);
    }),
  );
}
memberRoutes('students', 'student');
memberRoutes('teachers', 'teacher');

institutionRouter.get(
  '/students/:id/progress',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const id = idParam(req);
    const student = await User.findOne({ _id: id, institutionId, role: 'student' }).lean();
    if (!student) throw notFound('Student not found');
    ok(res, { student: publicUser(student), progress: await studentProgress(institutionId, id) });
  }),
);

institutionRouter.get(
  '/teachers/:id/activity',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const id = idParam(req);
    const teacher = await User.findOne({ _id: id, institutionId, role: 'teacher' }).lean();
    if (!teacher) throw notFound('Teacher not found');
    const [quizzes, published, assignments, classes, activity] = await Promise.all([
      Quiz.countDocuments({ institutionId, teacherId: id }),
      Quiz.countDocuments({ institutionId, teacherId: id, status: 'published' }),
      QuizAssignment.find({ institutionId, teacherId: id }).sort({ createdAt: -1 }).limit(10).populate('classId', 'name').lean(),
      Class.find({ institutionId, teacherIds: id }).select('name').lean(),
      recentActivity({ institutionId, actorId: id }, 15),
    ]);
    ok(res, {
      teacher: publicUser(teacher),
      stats: { quizzes, published, assignments: await QuizAssignment.countDocuments({ institutionId, teacherId: id }) },
      classes: classes.map((c) => ({ id: c._id.toString(), name: c.name })),
      recentAssignments: assignments.map((a) => ({ id: a._id.toString(), title: a.title, className: (a.classId as unknown as { name?: string })?.name, dueAt: a.dueAt, students: a.studentIds.length })),
      activity,
    });
  }),
);

/* -------------------------------- CSV import --------------------------------- */

const importSchema = z.object({ csv: z.string().min(1).max(500_000), commit: z.boolean().default(false) });
const importRowSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(120),
  username: usernameSchema,
  email: z.string().trim().toLowerCase().email('Invalid email').optional().or(z.literal('').transform(() => undefined)),
  className: z.string().trim().max(80).optional(),
  password: passwordSchema.optional().or(z.literal('').transform(() => undefined)),
});

/**
 * Validates a CSV of students (columns: fullName, username, email, class, password).
 * With `commit: false` returns a row-by-row preview; with `commit: true` creates all
 * accounts in one transaction, so a failure leaves nothing half-imported.
 */
institutionRouter.post(
  '/students/import',
  validate(importSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const rows = parseCsv(req.body.csv);
    if (rows.length < 2) throw badRequest('The file needs a header row and at least one student');
    if (rows.length > 1001) throw badRequest('Import at most 1,000 students at a time');
    const header = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ''));
    const col = (names: string[]) => header.findIndex((h) => names.includes(h));
    const idx = { fullName: col(['fullname', 'name']), username: col(['username']), email: col(['email']), className: col(['class', 'classname']), password: col(['password', 'initialpassword']) };
    if (idx.fullName < 0 || idx.username < 0) throw badRequest('Required columns: fullName, username (optional: email, class, password)');

    const classes = await Class.find({ institutionId: ctx.institutionId, status: 'active' }).select('name').lean();
    const classByName = new Map(classes.map((c) => [c.name.toLowerCase(), c._id]));
    const parsed = rows.slice(1).map((r, i) => {
      const get = (k: keyof typeof idx) => (idx[k] >= 0 ? (r[idx[k]] ?? '').trim() : undefined);
      const result = importRowSchema.safeParse({ fullName: get('fullName'), username: get('username'), email: get('email'), className: get('className') || undefined, password: get('password') });
      const errors = result.success ? [] : result.error.issues.map((x) => `${String(x.path[0])}: ${x.message}`);
      if (result.success && result.data.className && !classByName.has(result.data.className.toLowerCase())) errors.push(`class: "${result.data.className}" does not exist`);
      return { line: i + 2, data: result.success ? result.data : null, errors };
    });

    const usernames = parsed.map((p) => p.data?.username).filter(Boolean) as string[];
    const emails = parsed.map((p) => p.data?.email).filter(Boolean) as string[];
    const [takenUsers, takenEmails] = await Promise.all([
      User.find({ username: { $in: usernames } }).distinct('username'),
      emails.length ? User.find({ email: { $in: emails } }).distinct('email') : [],
    ]);
    const seen = new Set<string>();
    for (const p of parsed) {
      if (!p.data) continue;
      if (takenUsers.includes(p.data.username)) p.errors.push('username: already taken');
      if (p.data.email && (takenEmails as string[]).includes(p.data.email)) p.errors.push('email: already used');
      if (seen.has(p.data.username)) p.errors.push('username: duplicated in this file');
      seen.add(p.data.username);
    }
    const preview = parsed.map((p) => ({ line: p.line, fullName: p.data?.fullName, username: p.data?.username, email: p.data?.email, className: p.data?.className, credential: p.data?.password ? 'password' : 'invite', errors: p.errors }));
    const invalid = preview.filter((p) => p.errors.length).length;
    if (!req.body.commit || invalid) return ok(res, { committed: false, total: preview.length, invalid, rows: preview });

    const created = await mongoose.connection.transaction(async (session) => {
      const out: Array<{ username: string; inviteUrl?: string }> = [];
      for (const p of parsed) {
        const d = p.data!;
        const { user, inviteUrl } = await provisionUser(
          { role: 'student', institutionId: ctx.institutionId, fullName: d.fullName, username: d.username, email: d.email, credentialMode: d.password ? 'password' : 'invite', initialPassword: d.password, createdBy: ctx.userId },
          session,
        );
        const classId = d.className ? classByName.get(d.className.toLowerCase()) : undefined;
        if (classId) await Enrollment.create([{ institutionId: ctx.institutionId, classId, studentId: user._id }], { session });
        out.push({ username: user.username, inviteUrl });
      }
      return out;
    });
    await audit(req, { action: 'student.imported', targetType: 'User', summary: `Imported ${created.length} students from CSV` });
    ok(res, { committed: true, total: created.length, invalid: 0, created });
  }),
);

/* ---------------------------------- Classes ---------------------------------- */

async function assertOwned(institutionId: Types.ObjectId, subjectIds: string[], teacherIds: string[]) {
  const [s, t] = await Promise.all([
    Subject.countDocuments({ institutionId, _id: { $in: subjectIds } }),
    User.countDocuments({ institutionId, role: 'teacher', _id: { $in: teacherIds } }),
  ]);
  if (s !== new Set(subjectIds).size) throw badRequest('One or more subjects were not found');
  if (t !== new Set(teacherIds).size) throw badRequest('One or more teachers were not found');
}

async function classView(institutionId: Types.ObjectId) {
  const [classes, counts, subjects, teachers] = await Promise.all([
    Class.find({ institutionId }).sort({ status: 1, name: 1 }).lean(),
    Enrollment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { institutionId } }, { $group: { _id: '$classId', n: { $sum: 1 } } }]),
    Subject.find({ institutionId }).select('name').lean(),
    User.find({ institutionId, role: 'teacher' }).select('fullName').lean(),
  ]);
  const sName = new Map(subjects.map((s) => [s._id.toString(), s.name]));
  const tName = new Map(teachers.map((t) => [t._id.toString(), t.fullName]));
  return classes.map((c) => ({
    id: c._id.toString(),
    name: c.name,
    gradeLevel: c.gradeLevel,
    academicYear: c.academicYear,
    status: c.status,
    studentCount: counts.find((x) => x._id.equals(c._id))?.n ?? 0,
    subjectIds: c.subjectIds.map(String),
    subjects: c.subjectIds.map((id) => sName.get(id.toString())).filter(Boolean),
    teacherIds: c.teacherIds.map(String),
    teachers: c.teacherIds.map((id) => tName.get(id.toString())).filter(Boolean),
  }));
}

institutionRouter.get('/classes', ah(async (req, res) => ok(res, { items: await classView(tenantOf(req).institutionId) })));

function handleDup(err: unknown, what: string): never {
  if (isDuplicateKeyError(err)) throw conflict(`A ${what} with this name already exists`);
  throw err;
}

institutionRouter.post(
  '/classes',
  validate(classSchema),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    await assertOwned(institutionId, req.body.subjectIds, req.body.teacherIds);
    const klass = await Class.create({ ...req.body, institutionId }).catch((e) => handleDup(e, 'class'));
    await audit(req, { action: 'class.created', targetType: 'Class', targetId: klass._id, summary: `Created class ${klass.name}` });
    ok(res, { id: klass._id.toString() }, 201);
  }),
);

institutionRouter.patch(
  '/classes/:id',
  validate(classSchema.partial().extend({ status: z.enum(['active', 'archived']).optional() })),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    await assertOwned(institutionId, req.body.subjectIds ?? [], req.body.teacherIds ?? []);
    const klass = await Class.findOneAndUpdate({ _id: idParam(req), institutionId }, req.body, { new: true }).catch((e) => handleDup(e, 'class'));
    if (!klass) throw notFound('Class not found');
    await audit(req, { action: 'class.updated', targetType: 'Class', targetId: klass._id, summary: `Updated class ${klass.name}`, metadata: { fields: Object.keys(req.body) } });
    ok(res, { id: klass._id.toString() });
  }),
);

institutionRouter.get(
  '/classes/:id/students',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const classId = idParam(req);
    if (!(await Class.exists({ _id: classId, institutionId }))) throw notFound('Class not found');
    const ids = await Enrollment.find({ institutionId, classId }).distinct('studentId');
    const students = await User.find({ _id: { $in: ids }, institutionId }).sort({ fullName: 1 }).lean();
    ok(res, { items: students.map(publicUser) });
  }),
);

institutionRouter.put(
  '/classes/:id/students',
  validate(z.object({ studentIds: z.array(objectIdSchema).max(2000) })),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const classId = idParam(req);
    const klass = await Class.findOne({ _id: classId, institutionId });
    if (!klass) throw notFound('Class not found');
    const ids = [...new Set<string>(req.body.studentIds)].map((i) => new Types.ObjectId(i));
    const valid = await User.countDocuments({ _id: { $in: ids }, institutionId, role: 'student' });
    if (valid !== ids.length) throw badRequest('One or more students were not found');
    await mongoose.connection.transaction(async (session) => {
      await Enrollment.deleteMany({ institutionId, classId, studentId: { $nin: ids } }, { session });
      for (const studentId of ids) {
        await Enrollment.updateOne({ classId, studentId }, { $setOnInsert: { institutionId, classId, studentId } }, { upsert: true, session });
      }
    });
    await audit(req, { action: 'class.enrollment_updated', targetType: 'Class', targetId: classId, summary: `Set enrollment for ${klass.name} (${ids.length} students)` });
    ok(res, { count: ids.length });
  }),
);

/* --------------------------------- Subjects ---------------------------------- */

institutionRouter.get(
  '/subjects',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const [subjects, classes] = await Promise.all([Subject.find({ institutionId }).sort({ name: 1 }).lean(), Class.find({ institutionId }).select('subjectIds').lean()]);
    ok(res, {
      items: subjects.map((s) => ({ id: s._id.toString(), name: s.name, code: s.code, description: s.description, classCount: classes.filter((c) => c.subjectIds.some((x) => x.equals(s._id))).length })),
    });
  }),
);

institutionRouter.post(
  '/subjects',
  validate(subjectSchema),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const s = await Subject.create({ ...req.body, institutionId }).catch((e) => handleDup(e, 'subject'));
    await audit(req, { action: 'subject.created', targetType: 'Subject', targetId: s._id, summary: `Created subject ${s.name}` });
    ok(res, { id: s._id.toString() }, 201);
  }),
);

institutionRouter.patch(
  '/subjects/:id',
  validate(subjectSchema.partial()),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const s = await Subject.findOneAndUpdate({ _id: idParam(req), institutionId }, req.body, { new: true }).catch((e) => handleDup(e, 'subject'));
    if (!s) throw notFound('Subject not found');
    await audit(req, { action: 'subject.updated', targetType: 'Subject', targetId: s._id, summary: `Updated subject ${s.name}` });
    ok(res, { id: s._id.toString() });
  }),
);

institutionRouter.delete(
  '/subjects/:id',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const id = idParam(req);
    const inUse = await Class.exists({ institutionId, subjectIds: id });
    if (inUse) throw conflict('Remove this subject from all classes before deleting it');
    const s = await Subject.findOneAndDelete({ _id: id, institutionId });
    if (!s) throw notFound('Subject not found');
    await User.updateMany({ institutionId, subjectIds: id }, { $pull: { subjectIds: id } });
    await audit(req, { action: 'subject.deleted', targetType: 'Subject', targetId: id, summary: `Deleted subject ${s.name}` });
    ok(res, { success: true });
  }),
);

/* ---------------------------------- Reports ---------------------------------- */

async function assessmentReport(req: Request) {
  const { institutionId } = tenantOf(req);
  const assignments = await QuizAssignment.find({ institutionId }).sort({ createdAt: -1 }).limit(500).populate('classId', 'name').populate('teacherId', 'fullName').lean();
  const best = await bestAttempts({ institutionId, assignmentId: { $in: assignments.map((a) => a._id) } });
  return assignments.map((a) => {
    const rows = best.filter((b) => b.assignmentId.equals(a._id));
    const avg = rows.length ? rows.reduce((s, r) => s + r.best, 0) / rows.length : null;
    return {
      id: a._id.toString(),
      title: a.title,
      subject: a.subjectName,
      className: (a.classId as unknown as { name?: string })?.name,
      teacher: (a.teacherId as unknown as { fullName?: string })?.fullName,
      startAt: a.startAt,
      dueAt: a.dueAt,
      assigned: a.studentIds.length,
      completed: rows.length,
      completionRate: a.studentIds.length ? (rows.length / a.studentIds.length) * 100 : null,
      averageScore: avg,
    };
  });
}

institutionRouter.get('/reports/assessments', ah(async (req, res) => ok(res, { items: await assessmentReport(req) })));

institutionRouter.get(
  '/reports/students',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const summaries = await attachNames(await studentSummaries(institutionId));
    ok(res, { items: summaries.sort((a, b) => (a.average ?? 101) - (b.average ?? 101)) });
  }),
);

/** Institution-wide topic mastery (academic mastery only; XP never feeds it). */
institutionRouter.get(
  '/reports/mastery',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    ok(res, { items: await groupMastery(institutionId) });
  }),
);

institutionRouter.get(
  '/reports/:kind.csv',
  ah(async (req, res) => {
    const kind = req.params.kind;
    let csv: string;
    if (kind === 'assessments') {
      const rows = await assessmentReport(req);
      csv = toCsv(
        ['Quiz', 'Subject', 'Class', 'Teacher', 'Start', 'Due', 'Assigned', 'Completed', 'Completion %', 'Average %'],
        rows.map((r) => [r.title, r.subject, r.className, r.teacher, r.startAt, r.dueAt, r.assigned, r.completed, r.completionRate?.toFixed(1), r.averageScore?.toFixed(1)]),
      );
    } else if (kind === 'students') {
      const { institutionId } = tenantOf(req);
      const rows = await attachNames(await studentSummaries(institutionId));
      csv = toCsv(
        ['Student', 'Username', 'Assigned', 'Completed', 'Overdue', 'Average %', 'Needs attention'],
        rows.map((r) => [r.fullName, r.username, r.assigned, r.completed, r.overdue, r.average?.toFixed(1), r.needsAttention ? r.reason : '']),
      );
    } else if (kind === 'mastery') {
      const { institutionId } = tenantOf(req);
      const rows = await groupMastery(institutionId);
      csv = toCsv(['Subject', 'Topic', 'Average mastery %', 'Students assessed', 'Students below threshold'], rows.map((r) => [r.subjectName, r.topic, r.averageMastery.toFixed(1), r.students, r.weakStudents]));
    } else throw notFound('Unknown report');
    await audit(req, { action: 'report.exported', summary: `Exported ${kind} report` });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${kind}-report.csv"`);
    res.send(csv);
  }),
);

/* --------------------------------- Settings ---------------------------------- */

institutionRouter.get(
  '/settings',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const inst = await Institution.findById(institutionId).lean();
    if (!inst) throw notFound();
    const used = await GenerationJob.countDocuments({ institutionId, createdAt: { $gte: new Date(Date.now() - 86400_000) } });
    ok(res, { name: inst.name, code: inst.code, contactEmail: inst.contactEmail, phone: inst.phone, address: inst.address, dailyGenerationQuota: inst.dailyGenerationQuota, generationsLast24h: used, timezone: inst.timezone ?? DEFAULT_TIMEZONE, gamificationEnabled: inst.settings?.gamificationEnabled !== false });
  }),
);

institutionRouter.patch(
  '/settings',
  validate(
    z.object({
      name: z.string().trim().min(2).max(120).optional(),
      contactEmail: z.string().trim().toLowerCase().email().optional().or(z.literal('').transform(() => undefined)),
      phone: z.string().trim().max(30).optional(),
      address: z.string().trim().max(300).optional(),
    }),
  ),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    // Status and quotas are admin-controlled and deliberately not accepted here.
    await Institution.updateOne({ _id: institutionId }, req.body);
    await audit(req, { action: 'institution.profile_updated', targetType: 'Institution', targetId: institutionId, summary: 'Updated institution profile' });
    ok(res, { success: true });
  }),
);

institutionRouter.patch(
  '/settings/gamification',
  validate(gamificationSettingsSchema),
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const set: Record<string, unknown> = {};
    if (req.body.gamificationEnabled !== undefined) set['settings.gamificationEnabled'] = req.body.gamificationEnabled;
    if (req.body.timezone !== undefined) set.timezone = req.body.timezone;
    await Institution.updateOne({ _id: institutionId }, { $set: set });
    const parts = [
      req.body.gamificationEnabled !== undefined ? `gamification ${req.body.gamificationEnabled ? 'enabled' : 'disabled'}` : null,
      req.body.timezone ? `time zone ${req.body.timezone}` : null,
    ].filter(Boolean);
    await audit(req, { action: 'institution.gamification_updated', targetType: 'Institution', targetId: institutionId, summary: `Updated ${parts.join(', ')}`, metadata: req.body });
    const inst = await Institution.findById(institutionId).select('timezone settings').lean();
    ok(res, { timezone: inst?.timezone ?? DEFAULT_TIMEZONE, gamificationEnabled: inst?.settings?.gamificationEnabled !== false });
  }),
);

/* ---------------------------- Shared lookup lists ---------------------------- */

institutionRouter.get(
  '/lookups',
  ah(async (req, res) => {
    const { institutionId } = tenantOf(req);
    const [classes, subjects, teachers] = await Promise.all([
      Class.find({ institutionId, status: 'active' }).select('name').sort({ name: 1 }).lean(),
      Subject.find({ institutionId }).select('name').sort({ name: 1 }).lean(),
      User.find({ institutionId, role: 'teacher', status: { $ne: 'suspended' } }).select('fullName').sort({ fullName: 1 }).lean(),
    ]);
    ok(res, {
      classes: classes.map((c) => ({ id: c._id.toString(), name: c.name })),
      subjects: subjects.map((s) => ({ id: s._id.toString(), name: s.name })),
      teachers: teachers.map((t) => ({ id: t._id.toString(), name: t.fullName })),
    });
  }),
);

