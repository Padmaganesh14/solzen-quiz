import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Types } from 'mongoose';
import type { Role } from '@portal/shared';
import { env } from '../config/env';
import { AppError, forbidden, unauthorized } from '../lib/errors';
import { User } from '../models/User';
import { Institution } from '../models/Institution';

export interface AuthContext {
  userId: Types.ObjectId;
  role: Role;
  /** Null only for platform admins. Always derived from the database, never from the request. */
  institutionId: Types.ObjectId | null;
  fullName: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      ctx?: AuthContext;
      requestId?: string;
    }
  }
}

export const ACCESS_COOKIE = 'tp_at';
export const REFRESH_COOKIE = 'tp_rt';
export const CSRF_COOKIE = 'tp_csrf';

interface AccessPayload {
  sub: string;
  sid: string;
}

export function signAccessToken(userId: string, sessionFamily: string) {
  return jwt.sign({ sub: userId, sid: sessionFamily } satisfies AccessPayload, env.JWT_ACCESS_SECRET, {
    expiresIn: '15m',
    algorithm: 'HS256',
  });
}

/**
 * Verifies the access token, then reloads the user so suspensions, role changes and
 * institution suspensions take effect immediately rather than when the token expires.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.[ACCESS_COOKIE];
    if (!token) throw unauthorized();
    let payload: AccessPayload;
    try {
      payload = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] }) as AccessPayload;
    } catch {
      throw unauthorized('Session expired');
    }
    const user = await User.findById(payload.sub).select('role institutionId status fullName mustChangePassword').lean();
    if (!user || user.status !== 'active') throw unauthorized('Account is not active');
    // Accounts on a temporary password may only reach the auth endpoints until they change it.
    if (user.mustChangePassword && !req.baseUrl.endsWith('/auth')) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password to continue');
    }
    if (user.role !== 'admin') {
      if (!user.institutionId) throw unauthorized('Account is not linked to an institution');
      const inst = await Institution.findById(user.institutionId).select('status').lean();
      if (!inst || inst.status !== 'active') throw forbidden('Your institution account is suspended');
    }
    req.ctx = {
      userId: user._id,
      role: user.role as Role,
      institutionId: user.role === 'admin' ? null : (user.institutionId as Types.ObjectId),
      fullName: user.fullName,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.ctx) return next(unauthorized());
    if (!roles.includes(req.ctx.role)) return next(forbidden());
    next();
  };
}

/** Returns the request context; for use inside handlers mounted behind `authenticate`. */
export function ctxOf(req: Request): AuthContext {
  if (!req.ctx) throw unauthorized();
  return req.ctx;
}

/** Institution-scoped context: throws if the caller has no institution (i.e. is an admin). */
export function tenantOf(req: Request): AuthContext & { institutionId: Types.ObjectId } {
  const ctx = ctxOf(req);
  if (!ctx.institutionId) throw forbidden();
  return ctx as AuthContext & { institutionId: Types.ObjectId };
}

/** Standard guard for role routers: authenticate, then require one of the roles. */
export const guard = (...roles: Role[]) => [authenticate, requireRole(...roles)];
