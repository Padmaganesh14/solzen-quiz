import { z } from 'zod';

export const ROLES = ['student', 'teacher', 'institution', 'admin'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const ACCOUNT_STATUSES = ['active', 'suspended', 'invited'] as const;
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES);
export type AccountStatus = z.infer<typeof accountStatusSchema>;

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Username must be at least 3 characters')
  .max(40, 'Username must be at most 40 characters')
  .regex(/^[a-z0-9._-]+$/, 'Use letters, numbers, dots, dashes or underscores');

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password is too long')
  .regex(/[A-Za-z]/, 'Password must include a letter')
  .regex(/[0-9]/, 'Password must include a number');

export const loginSchema = z.object({
  // Not asked for on the login page: the account's own role is used. A client that still sends one
  // can only narrow the sign-in (a mismatch is refused); it never decides or changes the role.
  role: roleSchema.optional(),
  username: z.string().trim().toLowerCase().min(1, 'Enter your username').max(120),
  password: z.string().min(1, 'Enter your password').max(128),
  rememberMe: z.boolean().optional().default(false),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const googleLoginSchema = z.object({
  role: roleSchema,
  credential: z.string().min(20).max(4096),
  rememberMe: z.boolean().optional().default(false),
});
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>;

export const forgotPasswordSchema = z.object({
  username: z.string().trim().toLowerCase().min(1, 'Enter your username').max(120),
});

export const resetPasswordSchema = z
  .object({
    token: z.string().min(20).max(200),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password').max(128),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export interface SessionUser {
  id: string;
  fullName: string;
  username: string;
  email?: string;
  role: Role;
  institutionId?: string;
  institutionName?: string;
  /** False when the institution has turned SOLZEN XP off; the UI then hides gamification. */
  gamificationEnabled?: boolean;
  mustChangePassword: boolean;
}

export const ROLE_HOME: Record<Role, string> = {
  student: '/student/dashboard',
  teacher: '/teacher/dashboard',
  institution: '/institution/dashboard',
  admin: '/admin/dashboard',
};
