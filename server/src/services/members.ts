import mongoose, { Types } from 'mongoose';
import type { CreateMemberInput, ListQuery } from '@portal/shared';
import { badRequest, conflict, isDuplicateKeyError, notFound } from '../lib/errors';
import { escapeRegex, paginate } from '../lib/http';
import { Class, Enrollment, Subject } from '../models/Academic';
import { Session } from '../models/Session';
import { User } from '../models/User';
import { issueAuthToken, provisionUser, publicUser } from './accounts';
import { sendMail } from './mailer';

export type MemberRole = 'student' | 'teacher' | 'institution';

const toIds = (ids?: string[]) => (ids ?? []).map((id) => new Types.ObjectId(id));

/** Rejects class or subject ids that do not belong to this institution (tenant isolation). */
export async function assertOwnedRefs(institutionId: Types.ObjectId, classIds: Types.ObjectId[], subjectIds: Types.ObjectId[]) {
  const [classes, subjects] = await Promise.all([
    classIds.length ? Class.countDocuments({ _id: { $in: classIds }, institutionId }) : 0,
    subjectIds.length ? Subject.countDocuments({ _id: { $in: subjectIds }, institutionId }) : 0,
  ]);
  if (classes !== new Set(classIds.map(String)).size) throw badRequest('One or more classes were not found');
  if (subjects !== new Set(subjectIds.map(String)).size) throw badRequest('One or more subjects were not found');
}

async function syncClasses(institutionId: Types.ObjectId, userId: Types.ObjectId, role: MemberRole, classIds: Types.ObjectId[], session: mongoose.ClientSession) {
  if (role === 'student') {
    await Enrollment.deleteMany({ institutionId, studentId: userId, classId: { $nin: classIds } }, { session });
    for (const classId of classIds) {
      await Enrollment.updateOne({ classId, studentId: userId }, { $setOnInsert: { institutionId, classId, studentId: userId } }, { upsert: true, session });
    }
  } else if (role === 'teacher') {
    await Class.updateMany({ institutionId, teacherIds: userId, _id: { $nin: classIds } }, { $pull: { teacherIds: userId } }, { session });
    if (classIds.length) await Class.updateMany({ institutionId, _id: { $in: classIds } }, { $addToSet: { teacherIds: userId } }, { session });
  }
}

export async function createMember(institutionId: Types.ObjectId, role: MemberRole, input: CreateMemberInput, createdBy: Types.ObjectId) {
  const classIds = toIds(input.classIds);
  const subjectIds = toIds(input.subjectIds);
  await assertOwnedRefs(institutionId, classIds, subjectIds);
  try {
    return await mongoose.connection.transaction(async (session) => {
      const result = await provisionUser(
        {
          role,
          institutionId,
          fullName: input.fullName,
          username: input.username,
          email: input.email,
          subjectIds: input.subjectIds,
          status: input.status,
          credentialMode: input.credentialMode,
          initialPassword: input.initialPassword,
          createdBy,
        },
        session,
      );
      await syncClasses(institutionId, result.user._id, role, classIds, session);
      return result;
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const field = JSON.stringify((err as { keyPattern?: object }).keyPattern ?? {});
      throw conflict(field.includes('email') ? 'That email address is already used by another account' : 'That username is already taken');
    }
    throw err;
  }
}

export async function updateMember(
  institutionId: Types.ObjectId,
  id: Types.ObjectId,
  role: MemberRole,
  input: { fullName?: string; email?: string; classIds?: string[]; subjectIds?: string[]; status?: 'active' | 'suspended' },
) {
  const user = await User.findOne({ _id: id, institutionId, role });
  if (!user) throw notFound('Account not found');
  const classIds = input.classIds ? toIds(input.classIds) : null;
  const subjectIds = input.subjectIds ? toIds(input.subjectIds) : null;
  await assertOwnedRefs(institutionId, classIds ?? [], subjectIds ?? []);
  try {
    await mongoose.connection.transaction(async (session) => {
      if (input.fullName) user.fullName = input.fullName;
      if (input.email !== undefined) user.email = input.email || undefined;
      if (subjectIds) user.subjectIds = subjectIds;
      if (input.status) await applyStatus(user, input.status, session);
      await user.save({ session });
      if (classIds) await syncClasses(institutionId, user._id, role, classIds, session);
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict('That email address is already used by another account');
    throw err;
  }
  return user;
}

async function applyStatus(user: InstanceType<typeof User>, status: 'active' | 'suspended', session?: mongoose.ClientSession) {
  if (status === 'active' && user.status === 'invited') return; // stays invited until the invite is accepted
  user.status = status;
  if (status === 'suspended') await Session.updateMany({ userId: user._id, revokedAt: null }, { revokedAt: new Date() }, { session });
}

export async function setMemberStatus(filter: { _id: Types.ObjectId; institutionId?: Types.ObjectId; role?: { $in: string[] } | string }, status: 'active' | 'suspended') {
  const user = await User.findOne(filter);
  if (!user) throw notFound('Account not found');
  await applyStatus(user, status);
  await user.save();
  return user;
}

/** Issues a fresh invite (never activated) or reset link (active accounts) and emails it when possible. */
export async function issueCredentialLink(filter: { _id: Types.ObjectId; institutionId?: Types.ObjectId; role?: { $in: string[] } | string }, actor: Types.ObjectId) {
  const user = await User.findOne(filter);
  if (!user) throw notFound('Account not found');
  if (user.status === 'suspended') throw badRequest('Reactivate the account before resetting its credentials');
  const type = user.status === 'invited' ? 'invite' : 'reset';
  const link = await issueAuthToken(user._id, type, actor);
  const emailed = user.email
    ? await sendMail(user.email, type === 'invite' ? 'Your portal invitation' : 'Reset your portal password', `Hello ${user.fullName},\n\nUse this link to ${type === 'invite' ? 'activate your account' : 'choose a new password'}:\n${link}\n`)
    : false;
  return { link, emailed, type, expiresIn: type === 'invite' ? '7 days' : '1 hour' };
}

export async function listMembers(institutionId: Types.ObjectId | null, roles: string[], q: ListQuery) {
  const filter: Record<string, unknown> = { role: { $in: roles } };
  if (institutionId) filter.institutionId = institutionId;
  if (q.status) filter.status = q.status;
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ fullName: rx }, { username: rx }, { email: rx }];
  }
  if (q.classId && institutionId) {
    const cid = new Types.ObjectId(q.classId);
    if (roles.includes('student')) {
      const enrolled = await Enrollment.find({ institutionId, classId: cid }).distinct('studentId');
      filter._id = { $in: enrolled };
    } else {
      const klass = await Class.findOne({ _id: cid, institutionId }).lean();
      filter._id = { $in: klass?.teacherIds ?? [] };
    }
  }
  const { skip, limit } = paginate(q.page, q.pageSize);
  const [items, total] = await Promise.all([User.find(filter).sort({ fullName: 1 }).skip(skip).limit(limit).lean(), User.countDocuments(filter)]);
  return { items, total, page: q.page, pageSize: q.pageSize };
}

/** Adds class memberships to a page of users for display. */
export async function withClasses(institutionId: Types.ObjectId, users: Array<Parameters<typeof publicUser>[0]>) {
  const ids = users.map((u) => u._id);
  const [enrollments, classes] = await Promise.all([
    Enrollment.find({ institutionId, studentId: { $in: ids } }).lean(),
    Class.find({ institutionId }).select('name teacherIds').lean(),
  ]);
  const className = new Map(classes.map((c) => [c._id.toString(), c.name]));
  return users.map((u) => {
    const isStudent = u.role === 'student';
    const classIds = isStudent
      ? enrollments.filter((e) => e.studentId.equals(u._id)).map((e) => e.classId.toString())
      : classes.filter((c) => c.teacherIds.some((t) => t.equals(u._id))).map((c) => c._id.toString());
    return { ...publicUser(u), classIds, classNames: classIds.map((id) => className.get(id) ?? '') };
  });
}
