import { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import { z } from 'zod';
import { createInstitutionSchema, createMemberSchema, listQuerySchema, objectIdSchema, roleSchema, updateInstitutionSchema } from '@portal/shared';
import { conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { ah, escapeRegex, ok, paginate } from '../../lib/http';
import { ctxOf, guard } from '../../middleware/auth';
import { idParam, queryOf, validate } from '../../middleware/common';
import { AuditLog, Class, Institution, QuizAssignment, QuizAttempt, Quiz, User } from '../../models';
import { AIUsageLog, GenerationJob, Question, QuizGenerationCache } from '../../models/AI';
import { provisionUser, publicUser } from '../../services/accounts';
import { aiUsageDaily, aiUsageSummary, platformCounts, recentActivity } from '../../services/analytics';
import { audit } from '../../services/audit';
import { createMember, issueCredentialLink, listMembers, setMemberStatus } from '../../services/members';
import { getSettings, platformSettingsSchema, updateSettings } from '../../services/settings';

export const adminRouter = Router();
adminRouter.use(...guard('admin'));

/* ---------------------------------- Overview --------------------------------- */

adminRouter.get(
  '/analytics',
  ah(async (_req, res) => {
    const [counts, ai, daily, activity] = await Promise.all([platformCounts(), aiUsageSummary(), aiUsageDaily(14), recentActivity({}, 12)]);
    ok(res, { counts, ai, daily, activity });
  }),
);

/* -------------------------------- Institutions ------------------------------- */

const institutionListQuery = listQuerySchema;

adminRouter.get(
  '/institutions',
  validate(institutionListQuery, 'query'),
  ah(async (req, res) => {
    const q = queryOf(req, institutionListQuery);
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (q.search) {
      const rx = new RegExp(escapeRegex(q.search), 'i');
      filter.$or = [{ name: rx }, { code: rx }];
    }
    const { skip, limit } = paginate(q.page, q.pageSize);
    const [items, total] = await Promise.all([Institution.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(), Institution.countDocuments(filter)]);
    const ids = items.map((i) => i._id);
    const counts = await User.aggregate<{ _id: { i: Types.ObjectId; r: string }; n: number }>([
      { $match: { institutionId: { $in: ids }, role: { $in: ['student', 'teacher'] }, status: { $ne: 'suspended' } } },
      { $group: { _id: { i: '$institutionId', r: '$role' }, n: { $sum: 1 } } },
    ]);
    const count = (id: Types.ObjectId, role: string) => counts.find((c) => c._id.i.equals(id) && c._id.r === role)?.n ?? 0;
    ok(res, {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: items.map((i) => ({
        id: i._id.toString(),
        name: i.name,
        code: i.code,
        status: i.status,
        contactEmail: i.contactEmail,
        dailyGenerationQuota: i.dailyGenerationQuota,
        createdAt: i.createdAt,
        students: count(i._id, 'student'),
        teachers: count(i._id, 'teacher'),
      })),
    });
  }),
);

adminRouter.post(
  '/institutions',
  validate(createInstitutionSchema),
  ah(async (req, res) => {
    const input = req.body as z.infer<typeof createInstitutionSchema>;
    const ctx = ctxOf(req);
    const settings = await getSettings();
    try {
      const result = await mongoose.connection.transaction(async (session) => {
        const [inst] = await Institution.create(
          [{ name: input.name, code: input.code, contactEmail: input.contactEmail, phone: input.phone, address: input.address, dailyGenerationQuota: settings.defaultDailyGenerationQuota }],
          { session },
        );
        const admin = await provisionUser(
          {
            role: 'institution',
            institutionId: inst._id,
            fullName: input.adminFullName,
            username: input.adminUsername,
            email: input.adminEmail,
            credentialMode: input.credentialMode,
            initialPassword: input.initialPassword,
            createdBy: ctx.userId,
          },
          session,
        );
        return { inst, admin };
      });
      await audit(req, {
        action: 'institution.created',
        targetType: 'Institution',
        targetId: result.inst._id,
        institutionId: result.inst._id,
        summary: `Created institution ${result.inst.name} with administrator ${result.admin.user.username}`,
      });
      ok(res, { id: result.inst._id.toString(), inviteUrl: result.admin.inviteUrl, emailed: result.admin.emailed }, 201);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const key = JSON.stringify((err as { keyPattern?: object }).keyPattern ?? {});
        throw conflict(key.includes('code') ? 'That institution code is already in use' : key.includes('email') ? 'That email is already used by another account' : 'That username is already taken');
      }
      throw err;
    }
  }),
);

adminRouter.get(
  '/institutions/:id',
  ah(async (req, res) => {
    const id = idParam(req);
    const inst = await Institution.findById(id).lean();
    if (!inst) throw notFound('Institution not found');
    const [students, teachers, admins, classes, quizzes, assignments, attempts, ai, activity] = await Promise.all([
      User.countDocuments({ institutionId: id, role: 'student', status: { $ne: 'suspended' } }),
      User.countDocuments({ institutionId: id, role: 'teacher', status: { $ne: 'suspended' } }),
      User.find({ institutionId: id, role: 'institution' }).lean(),
      Class.countDocuments({ institutionId: id, status: 'active' }),
      Quiz.countDocuments({ institutionId: id }),
      QuizAssignment.countDocuments({ institutionId: id }),
      QuizAttempt.countDocuments({ institutionId: id, status: 'submitted' }),
      aiUsageSummary({ institutionId: id }),
      recentActivity({ institutionId: id }, 10),
    ]);
    ok(res, {
      institution: { id: inst._id.toString(), name: inst.name, code: inst.code, status: inst.status, contactEmail: inst.contactEmail, phone: inst.phone, address: inst.address, dailyGenerationQuota: inst.dailyGenerationQuota, createdAt: inst.createdAt },
      stats: { students, teachers, classes, quizzes, assignments, attempts },
      admins: admins.map(publicUser),
      ai,
      activity,
    });
  }),
);

adminRouter.patch(
  '/institutions/:id',
  validate(updateInstitutionSchema),
  ah(async (req, res) => {
    const id = idParam(req);
    const inst = await Institution.findByIdAndUpdate(id, req.body, { returnDocument: 'after' });
    if (!inst) throw notFound('Institution not found');
    const statusChanged = req.body.status !== undefined;
    await audit(req, {
      action: statusChanged ? `institution.${req.body.status === 'suspended' ? 'suspended' : 'activated'}` : 'institution.updated',
      targetType: 'Institution',
      targetId: id,
      institutionId: id,
      summary: `${statusChanged ? (req.body.status === 'suspended' ? 'Suspended' : 'Activated') : 'Updated'} institution ${inst.name}`,
      metadata: { fields: Object.keys(req.body) },
    });
    ok(res, { id: inst._id.toString(), status: inst.status });
  }),
);

adminRouter.post(
  '/institutions/:id/admins',
  validate(createMemberSchema),
  ah(async (req, res) => {
    const id = idParam(req);
    if (!(await Institution.exists({ _id: id }))) throw notFound('Institution not found');
    const result = await createMember(id, 'institution', req.body, ctxOf(req).userId);
    await audit(req, { action: 'user.created', targetType: 'User', targetId: result.user._id, institutionId: id, summary: `Created institution administrator ${result.user.username}` });
    ok(res, { user: publicUser(result.user), inviteUrl: result.inviteUrl, emailed: result.emailed }, 201);
  }),
);

/* ------------------------------------ Users ---------------------------------- */

adminRouter.get(
  '/users',
  validate(listQuerySchema, 'query'),
  ah(async (req, res) => {
    const q = queryOf(req, listQuerySchema);
    const roles = q.role && roleSchema.safeParse(q.role).success ? [q.role] : ['student', 'teacher', 'institution', 'admin'];
    const result = await listMembers(q.institutionId ? new Types.ObjectId(q.institutionId) : null, roles, q);
    const insts = await Institution.find({ _id: { $in: result.items.map((u) => u.institutionId).filter(Boolean) } }).select('name').lean();
    const name = new Map(insts.map((i) => [i._id.toString(), i.name]));
    ok(res, { ...result, items: result.items.map((u) => ({ ...publicUser(u), institutionName: u.institutionId ? name.get(u.institutionId.toString()) : undefined })) });
  }),
);

const adminCreateUserSchema = z.intersection(createMemberSchema, z.object({ institutionId: objectIdSchema, role: z.enum(['student', 'teacher', 'institution']) }));

adminRouter.post(
  '/users',
  validate(adminCreateUserSchema),
  ah(async (req, res) => {
    const iid = new Types.ObjectId(req.body.institutionId);
    if (!(await Institution.exists({ _id: iid }))) throw notFound('Institution not found');
    const result = await createMember(iid, req.body.role, req.body, ctxOf(req).userId);
    await audit(req, { action: 'user.created', targetType: 'User', targetId: result.user._id, institutionId: iid, summary: `Created ${req.body.role} ${result.user.username}` });
    ok(res, { user: publicUser(result.user), inviteUrl: result.inviteUrl, emailed: result.emailed }, 201);
  }),
);

const statusBody = z.object({ status: z.enum(['active', 'suspended']) });

adminRouter.post(
  '/users/:id/status',
  validate(statusBody),
  ah(async (req, res) => {
    const id = idParam(req);
    // Admins cannot suspend themselves (prevents locking the platform out).
    if (id.equals(ctxOf(req).userId)) throw conflict('You cannot change the status of your own account');
    const user = await setMemberStatus({ _id: id }, req.body.status);
    await audit(req, { action: `user.${req.body.status === 'suspended' ? 'suspended' : 'activated'}`, targetType: 'User', targetId: id, institutionId: user.institutionId, summary: `${req.body.status === 'suspended' ? 'Suspended' : 'Activated'} ${user.username}` });
    ok(res, { user: publicUser(user) });
  }),
);

adminRouter.post(
  '/users/:id/credential-link',
  ah(async (req, res) => {
    const id = idParam(req);
    const result = await issueCredentialLink({ _id: id }, ctxOf(req).userId);
    const user = await User.findById(id).select('username institutionId').lean();
    await audit(req, { action: 'user.credentials_reset', targetType: 'User', targetId: id, institutionId: user?.institutionId, summary: `Issued ${result.type} link for ${user?.username}` });
    ok(res, result);
  }),
);

adminRouter.get(
  '/users/:id/audit',
  ah(async (req, res) => {
    const id = idParam(req).toString();
    const logs = await AuditLog.find({ $or: [{ targetId: id }, { actorId: new Types.ObjectId(id) }] }).sort({ createdAt: -1 }).limit(50).lean();
    ok(res, { items: logs.map((l) => ({ id: l._id.toString(), action: l.action, summary: l.summary, actorName: l.actorName, createdAt: l.createdAt, ip: l.ip })) });
  }),
);

/* ---------------------------------- AI usage --------------------------------- */

adminRouter.get(
  '/ai-usage',
  ah(async (_req, res) => {
    const since30 = new Date(Date.now() - 30 * 86400_000);
    const [summary, last30, daily, byModel, byInstitution, failedJobs, cache, settings] = await Promise.all([
      aiUsageSummary(),
      aiUsageSummary({ createdAt: { $gte: since30 } }),
      aiUsageDaily(30),
      AIUsageLog.aggregate([
        { $match: { cacheHit: false } },
        { $group: { _id: '$model', requests: { $sum: 1 }, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' }, cost: { $sum: '$estimatedCostUsd' } } },
        { $sort: { requests: -1 } },
      ]),
      AIUsageLog.aggregate([
        { $group: { _id: '$institutionId', requests: { $sum: 1 }, hits: { $sum: { $cond: ['$cacheHit', 1, 0] } }, cost: { $sum: '$estimatedCostUsd' } } },
        { $sort: { requests: -1 } },
        { $limit: 20 },
        { $lookup: { from: 'institutions', localField: '_id', foreignField: '_id', as: 'inst' } },
      ]),
      GenerationJob.find({ status: 'failed' }).sort({ createdAt: -1 }).limit(20).populate('institutionId', 'name').populate('teacherId', 'fullName').lean(),
      QuizGenerationCache.find().sort({ updatedAt: -1 }).limit(50).lean(),
      getSettings(),
    ]);
    ok(res, {
      summary,
      last30,
      daily,
      byModel: byModel.map((m) => ({ model: m._id ?? 'unknown', requests: m.requests, inputTokens: m.inputTokens, outputTokens: m.outputTokens, cost: m.cost })),
      byInstitution: byInstitution.map((r) => ({ institutionId: r._id?.toString(), name: r.inst[0]?.name ?? '—', requests: r.requests, hitRate: r.requests ? (r.hits / r.requests) * 100 : null, cost: r.cost })),
      failedJobs: failedJobs.map((j) => ({
        id: j._id.toString(),
        institution: (j.institutionId as unknown as { name?: string })?.name,
        teacher: (j.teacherId as unknown as { fullName?: string })?.fullName,
        error: j.error,
        correlationId: j.correlationId,
        createdAt: j.createdAt,
      })),
      cache: cache.map((c) => ({
        id: c._id.toString(),
        scope: c.scope,
        status: c.status,
        subject: c.subject,
        summary: c.requestSummary,
        model: c.model,
        promptVersion: c.promptVersion,
        hitCount: c.hitCount,
        questions: c.questionIds.length,
        updatedAt: c.updatedAt,
        reviewStatus: c.reviewStatus,
      })),
      settings,
    });
  }),
);

adminRouter.post(
  '/ai-cache/:id/invalidate',
  validate(z.object({ reason: z.string().trim().min(3).max(300) })),
  ah(async (req, res) => {
    const id = idParam(req);
    const entry = await QuizGenerationCache.findOneAndUpdate({ _id: id, status: { $ne: 'generating' } }, { status: 'invalidated', invalidatedReason: req.body.reason, reviewStatus: 'rejected' }, { returnDocument: 'after' });
    if (!entry) throw notFound('Cache entry not found or still generating');
    // Rejected questions must not come back through the question bank either.
    await Question.updateMany({ _id: { $in: entry.questionIds } }, { flagged: true, flaggedReason: req.body.reason });
    await audit(req, { action: 'ai.cache_invalidated', targetType: 'QuizGenerationCache', targetId: id, institutionId: entry.institutionId, summary: `Invalidated cached question set (${entry.requestSummary ?? id})`, metadata: { reason: req.body.reason } });
    ok(res, { success: true });
  }),
);

/* ----------------------------------- Audit ----------------------------------- */

const auditQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  institutionId: objectIdSchema.optional(),
  action: z.string().trim().max(60).optional(),
  search: z.string().trim().max(100).optional(),
});

adminRouter.get(
  '/audit-logs',
  validate(auditQuery, 'query'),
  ah(async (req, res) => {
    const q = queryOf(req, auditQuery);
    const filter: Record<string, unknown> = {};
    if (q.institutionId) filter.institutionId = new Types.ObjectId(q.institutionId);
    if (q.action) filter.action = new RegExp(`^${escapeRegex(q.action)}`);
    if (q.search) {
      const rx = new RegExp(escapeRegex(q.search), 'i');
      filter.$or = [{ summary: rx }, { actorName: rx }];
    }
    const { skip, limit } = paginate(q.page, q.pageSize);
    const [items, total] = await Promise.all([AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('institutionId', 'name').lean(), AuditLog.countDocuments(filter)]);
    ok(res, {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: items.map((l) => ({
        id: l._id.toString(),
        action: l.action,
        summary: l.summary,
        actorName: l.actorName,
        actorRole: l.actorRole,
        institution: (l.institutionId as unknown as { name?: string } | null)?.name,
        ip: l.ip,
        requestId: l.requestId,
        createdAt: l.createdAt,
      })),
    });
  }),
);

/* ---------------------------------- Settings --------------------------------- */

adminRouter.get('/settings', ah(async (_req, res) => ok(res, await getSettings())));

adminRouter.put(
  '/settings',
  validate(platformSettingsSchema.partial()),
  ah(async (req, res) => {
    const before = await getSettings();
    const value = await updateSettings(req.body, ctxOf(req).userId);
    await audit(req, {
      action: 'platform.settings_updated',
      targetType: 'PlatformSetting',
      summary: 'Updated platform settings',
      metadata: { changed: Object.keys(req.body).filter((k) => JSON.stringify((before as Record<string, unknown>)[k]) !== JSON.stringify((value as Record<string, unknown>)[k])) },
    });
    ok(res, value);
  }),
);
