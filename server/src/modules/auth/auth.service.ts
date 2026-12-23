import type { Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { Types } from 'mongoose';
import type { AuthContext } from '../../middleware/auth';
import type { Role, SessionUser } from '@portal/shared';
import { env } from '../../config/env';
import { AppError, badRequest, serviceUnavailable, unauthorized } from '../../lib/errors';
import { hashSecret, randomToken } from '../../lib/crypto';
import { ACCESS_COOKIE, CSRF_COOKIE, REFRESH_COOKIE, signAccessToken } from '../../middleware/auth';
import { AuthToken } from '../../models/AuthToken';
import { Institution } from '../../models/Institution';
import { Session } from '../../models/Session';
import { User } from '../../models/User';
import { dummyVerify, hashPassword, issueAuthToken, verifyPassword } from '../../services/accounts';
import { sendMail } from '../../services/mailer';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const SHORT_SESSION_MS = 24 * 3600 * 1000;
const LONG_SESSION_MS = 30 * 24 * 3600 * 1000;
const GENERIC_LOGIN_ERROR = 'Invalid username or password';
const GENERIC_LOGIN_ERROR_WITH_ROLE = 'Invalid username, password or role';

const baseCookie = () => ({ httpOnly: true, secure: env.COOKIE_SECURE, sameSite: 'lax' as const });

function setAuthCookies(res: Response, access: string, refresh: string, rememberMe: boolean) {
  res.cookie(ACCESS_COOKIE, access, { ...baseCookie(), path: '/', maxAge: 15 * 60 * 1000 });
  res.cookie(REFRESH_COOKIE, refresh, {
    ...baseCookie(),
    path: '/api/auth',
    // Without "remember me" the refresh cookie lives only for the browser session.
    ...(rememberMe ? { maxAge: LONG_SESSION_MS } : {}),
  });
  issueCsrfCookie(res);
}

export function issueCsrfCookie(res: Response) {
  const token = randomToken(24);
  res.cookie(CSRF_COOKIE, token, { httpOnly: false, secure: env.COOKIE_SECURE, sameSite: 'lax', path: '/' });
  return token;
}

export function clearAuthCookies(res: Response) {
  res.clearCookie(ACCESS_COOKIE, { ...baseCookie(), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...baseCookie(), path: '/api/auth' });
}

async function startSession(req: Request, res: Response, userId: Types.ObjectId, rememberMe: boolean, family?: string) {
  const refresh = randomToken(48);
  const fam = family ?? randomToken(12);
  await Session.create({
    userId,
    family: fam,
    tokenHash: hashSecret(refresh),
    rememberMe,
    expiresAt: new Date(Date.now() + (rememberMe ? LONG_SESSION_MS : SHORT_SESSION_MS)),
    userAgent: req.get('user-agent')?.slice(0, 200),
    ip: req.ip,
  });
  setAuthCookies(res, signAccessToken(userId.toString(), fam), refresh, rememberMe);
}

export async function sessionUser(userId: Types.ObjectId | string): Promise<SessionUser> {
  const user = await User.findById(userId).lean();
  if (!user) throw unauthorized();
  const inst = user.institutionId ? await Institution.findById(user.institutionId).select('name settings').lean() : null;
  return {
    id: user._id.toString(),
    fullName: user.fullName,
    username: user.username,
    email: user.email ?? undefined,
    role: user.role as Role,
    institutionId: user.institutionId?.toString(),
    institutionName: inst?.name,
    gamificationEnabled: inst ? inst.settings?.gamificationEnabled !== false : undefined,
    mustChangePassword: user.mustChangePassword,
  };
}

export function contextFromSessionUser(user: SessionUser): AuthContext {
  return {
    userId: new Types.ObjectId(user.id),
    role: user.role,
    institutionId: user.institutionId ? new Types.ObjectId(user.institutionId) : null,
    fullName: user.fullName,
  };
}

async function assertInstitutionActive(user: { role: string; institutionId?: Types.ObjectId | null }) {
  if (user.role === 'admin') return;
  const inst = user.institutionId ? await Institution.findById(user.institutionId).select('status').lean() : null;
  if (!inst || inst.status !== 'active') {
    throw new AppError(403, 'INSTITUTION_SUSPENDED', 'Your institution account is not active. Contact your administrator.');
  }
}

export async function loginWithPassword(
  req: Request,
  res: Response,
  input: { role?: Role; username: string; password: string; rememberMe: boolean },
) {
  // Depends only on what was sent, never on the account, so it reveals nothing about it.
  const loginError = input.role ? GENERIC_LOGIN_ERROR_WITH_ROLE : GENERIC_LOGIN_ERROR;
  const user = await User.findOne({ username: input.username }).select('+passwordHash +failedLoginCount +lockedUntil');
  if (!user || !user.passwordHash) {
    await dummyVerify(input.password);
    throw unauthorized(loginError);
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    // Tell the client exactly how long to wait so it can show a countdown instead of guessing.
    const retryAfterSeconds = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 1000);
    res.setHeader('Retry-After', String(retryAfterSeconds));
    const minutes = Math.ceil(retryAfterSeconds / 60);
    throw new AppError(423, 'LOCKED', `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'} or reset your password.`, { retryAfterSeconds });
  }
  const valid = await verifyPassword(user.passwordHash, input.password);
  // The role always comes from the account. If a client sends one, a mismatch counts as a wrong password.
  if (!valid || (input.role && user.role !== input.role)) {
    const failures = (user.failedLoginCount ?? 0) + 1;
    user.failedLoginCount = failures >= MAX_FAILURES ? 0 : failures;
    if (failures >= MAX_FAILURES) user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60_000);
    await user.save();
    throw unauthorized(loginError);
  }
  if (user.status !== 'active') throw new AppError(403, 'ACCOUNT_INACTIVE', 'This account is not active. Contact your institution.');
  await assertInstitutionActive(user);
  user.failedLoginCount = 0;
  user.lockedUntil = null;
  user.lastLoginAt = new Date();
  await user.save();
  await startSession(req, res, user._id, input.rememberMe);
  return sessionUser(user._id);
}

let googleClient: OAuth2Client | null = null;

export async function loginWithGoogle(req: Request, res: Response, input: { role: Role; credential: string; rememberMe: boolean }) {
  if (!env.GOOGLE_CLIENT_ID) throw serviceUnavailable('Google sign-in is not configured');
  googleClient ??= new OAuth2Client(env.GOOGLE_CLIENT_ID);
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: input.credential, audience: env.GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch {
    throw unauthorized('Google sign-in could not be verified');
  }
  if (!payload?.sub || !payload.email || !payload.email_verified) {
    throw unauthorized('Your Google account email must be verified');
  }
  const email = payload.email.toLowerCase();
  // Match only existing, institution- or admin-provisioned accounts. Google never creates accounts.
  let user = await User.findOne({ googleSub: payload.sub });
  if (!user) {
    user = await User.findOne({ email, googleSub: { $exists: false } });
    if (user) user.googleSub = payload.sub;
  }
  if (!user || user.role !== input.role) {
    throw new AppError(403, 'NOT_AUTHORISED', 'This Google account is not linked to a portal account for the selected role.');
  }
  if (user.status === 'suspended') throw new AppError(403, 'ACCOUNT_INACTIVE', 'This account is suspended. Contact your institution.');
  await assertInstitutionActive(user);
  if (user.status === 'invited') {
    // Signing in with the invited, verified email address accepts the invitation.
    user.status = 'active';
    await AuthToken.updateMany({ userId: user._id, type: 'invite', usedAt: null }, { usedAt: new Date() });
  }
  user.lastLoginAt = new Date();
  await user.save();
  await startSession(req, res, user._id, input.rememberMe);
  return sessionUser(user._id);
}

export async function refreshSession(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw unauthorized();
  const session = await Session.findOne({ tokenHash: hashSecret(token) });
  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    clearAuthCookies(res);
    throw unauthorized('Session expired');
  }
  if (session.rotatedAt) {
    // A rotated token was presented again: assume theft and end every session in the family.
    await Session.updateMany({ family: session.family }, { revokedAt: new Date() });
    clearAuthCookies(res);
    throw unauthorized('Session expired');
  }
  const user = await User.findById(session.userId).select('status role institutionId').lean();
  if (!user || user.status !== 'active') {
    clearAuthCookies(res);
    throw unauthorized('Account is not active');
  }
  await assertInstitutionActive(user);
  // Atomic claim prevents two parallel refreshes from both succeeding.
  const claimed = await Session.updateOne({ _id: session._id, rotatedAt: null }, { rotatedAt: new Date() });
  if (claimed.modifiedCount !== 1) throw unauthorized('Session expired');
  await startSession(req, res, session.userId, session.rememberMe, session.family);
  return sessionUser(session.userId);
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (token) {
    const session = await Session.findOne({ tokenHash: hashSecret(token) }).lean();
    if (session) await Session.updateMany({ family: session.family }, { revokedAt: new Date() });
  }
  clearAuthCookies(res);
}

export async function requestPasswordReset(username: string) {
  const user = await User.findOne({ username, status: 'active' }).lean();
  // Same response regardless of outcome so usernames cannot be enumerated.
  if (!user?.email) return;
  const link = await issueAuthToken(user._id, 'reset');
  await sendMail(
    user.email,
    'Reset your portal password',
    `Hello ${user.fullName},\n\nUse this link within one hour to choose a new password:\n${link}\n\nIf you did not request this, you can ignore this email.`,
  );
}

/** Consumes an invite or reset token and sets the password. Revokes existing sessions. */
export async function completeTokenFlow(type: 'invite' | 'reset', token: string, password: string) {
  const record = await AuthToken.findOneAndUpdate(
    { tokenHash: hashSecret(token), type, usedAt: null, expiresAt: { $gt: new Date() } },
    { usedAt: new Date() },
  );
  if (!record) throw badRequest('This link is invalid or has expired. Ask your institution for a new one.');
  const user = await User.findById(record.userId);
  if (!user || user.status === 'suspended') throw badRequest('This account is not active.');
  user.passwordHash = await hashPassword(password);
  user.mustChangePassword = false;
  if (user.status === 'invited') user.status = 'active';
  await user.save();
  await Session.updateMany({ userId: user._id, revokedAt: null }, { revokedAt: new Date() });
  return { username: user.username, role: user.role };
}

export async function changePassword(userId: Types.ObjectId, current: string, next: string) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, current))) {
    throw badRequest('Current password is incorrect');
  }
  if (current === next) throw badRequest('Choose a password different from your current one');
  user.passwordHash = await hashPassword(next);
  user.mustChangePassword = false;
  await user.save();
}
