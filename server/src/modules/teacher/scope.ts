import type { Types } from 'mongoose';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { Class, Enrollment } from '../../models/Academic';

type Id = Types.ObjectId;

/** Classes this teacher is assigned to by their institution. */
export async function teacherClasses(institutionId: Id, teacherId: Id) {
  return Class.find({ institutionId, teacherIds: teacherId, status: 'active' }).select('name subjectIds').lean();
}

export async function teacherClassIds(institutionId: Id, teacherId: Id) {
  return (await teacherClasses(institutionId, teacherId)).map((c) => c._id);
}

/**
 * Throws unless the class belongs to the institution and the teacher teaches it. Reports may read
 * archived classes; new work (`requireActive`) can only go to active ones.
 */
export async function assertTeachesClass(institutionId: Id, teacherId: Id, classId: Id, opts: { requireActive?: boolean } = {}) {
  const klass = await Class.findOne({ _id: classId, institutionId }).lean();
  if (!klass) throw notFound('Class not found');
  if (!klass.teacherIds.some((t) => t.equals(teacherId))) throw forbidden('You are not assigned to this class');
  if (opts.requireActive && klass.status !== 'active') throw badRequest('This class is archived');
  return klass;
}

/** Students enrolled in any of the teacher's classes. */
export async function teacherStudentIds(institutionId: Id, teacherId: Id) {
  const classIds = await teacherClassIds(institutionId, teacherId);
  return Enrollment.find({ institutionId, classId: { $in: classIds } }).distinct('studentId') as Promise<Id[]>;
}

export async function assertTeachesStudent(institutionId: Id, teacherId: Id, studentId: Id) {
  const ids = await teacherStudentIds(institutionId, teacherId);
  if (!ids.some((s) => s.equals(studentId))) throw notFound('Student not found');
}
