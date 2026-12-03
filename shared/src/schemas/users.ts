import { z } from 'zod';
import { accountStatusSchema, passwordSchema, usernameSchema } from './auth';

export const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email')
  .max(160)
  .optional()
  .or(z.literal('').transform(() => undefined));

/** Either an explicit initial password or an invitation link (sent by email or copied by the admin). */
const credentialFields = {
  credentialMode: z.enum(['password', 'invite']).default('invite'),
  initialPassword: passwordSchema.optional(),
};

function requirePasswordWhenChosen<T extends { credentialMode: string; initialPassword?: string }>(
  v: T,
  ctx: z.RefinementCtx,
) {
  if (v.credentialMode === 'password' && !v.initialPassword) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['initialPassword'], message: 'Set an initial password' });
  }
}

export const createInstitutionSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    code: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(24)
      .regex(/^[a-z0-9-]+$/, 'Use lowercase letters, numbers and dashes'),
    contactEmail: optionalEmail,
    phone: z.string().trim().max(30).optional(),
    address: z.string().trim().max(300).optional(),
    adminFullName: z.string().trim().min(2).max(120),
    adminUsername: usernameSchema,
    adminEmail: optionalEmail,
    ...credentialFields,
  })
  .superRefine(requirePasswordWhenChosen);
export type CreateInstitutionInput = z.infer<typeof createInstitutionSchema>;

export const updateInstitutionSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  contactEmail: optionalEmail,
  phone: z.string().trim().max(30).optional(),
  address: z.string().trim().max(300).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  dailyGenerationQuota: z.number().int().min(0).max(10000).optional(),
});

export const createMemberSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    username: usernameSchema,
    email: optionalEmail,
    classIds: z.array(objectIdSchema).max(50).default([]),
    subjectIds: z.array(objectIdSchema).max(50).default([]),
    status: z.enum(['active', 'suspended']).default('active'),
    ...credentialFields,
  })
  .superRefine(requirePasswordWhenChosen);
export type CreateMemberInput = z.infer<typeof createMemberSchema>;

export const updateMemberSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: optionalEmail,
  classIds: z.array(objectIdSchema).max(50).optional(),
  subjectIds: z.array(objectIdSchema).max(50).optional(),
  status: accountStatusSchema.exclude(['invited']).optional(),
});

const classFields = {
  name: z.string().trim().min(1).max(80),
  gradeLevel: z.string().trim().max(40).optional(),
  academicYear: z.string().trim().max(20).optional(),
  subjectIds: z.array(objectIdSchema).max(50),
  teacherIds: z.array(objectIdSchema).max(50),
};

export const classSchema = z.object({
  ...classFields,
  subjectIds: classFields.subjectIds.default([]),
  teacherIds: classFields.teacherIds.default([]),
});

/**
 * Partial class update. Deliberately has no defaults: `classSchema.partial()` would still apply
 * `default([])`, so archiving or renaming a class would silently remove all its teachers and subjects.
 */
export const classUpdateSchema = z.object(classFields).partial().extend({ status: z.enum(['active', 'archived']).optional() });

export const subjectSchema = z.object({
  name: z.string().trim().min(1).max(80),
  code: z.string().trim().toUpperCase().max(20).optional(),
  description: z.string().trim().max(300).optional(),
});

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.string().trim().max(20).optional(),
  role: z.string().trim().max(20).optional(),
  institutionId: objectIdSchema.optional(),
  classId: objectIdSchema.optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
