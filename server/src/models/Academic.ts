import { Schema, model } from 'mongoose';

const caseInsensitive = { locale: 'en', strength: 2 };

const subjectSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    name: { type: String, required: true, trim: true },
    code: String,
    description: String,
  },
  { timestamps: true },
);
subjectSchema.index({ institutionId: 1, name: 1 }, { unique: true, collation: caseInsensitive });
export const Subject = model('Subject', subjectSchema);

const classSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    name: { type: String, required: true, trim: true },
    gradeLevel: String,
    academicYear: String,
    subjectIds: [{ type: Schema.Types.ObjectId, ref: 'Subject' }],
    // Teachers authorised for this class. Drives every teacher-scope check.
    teacherIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    status: { type: String, enum: ['active', 'archived'], default: 'active' },
  },
  { timestamps: true },
);
classSchema.index({ institutionId: 1, name: 1 }, { unique: true, collation: caseInsensitive });
classSchema.index({ institutionId: 1, teacherIds: 1 });
export const Class = model('Class', classSchema);

const enrollmentSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);
enrollmentSchema.index({ classId: 1, studentId: 1 }, { unique: true });
enrollmentSchema.index({ institutionId: 1, studentId: 1 });
export const Enrollment = model('Enrollment', enrollmentSchema);
