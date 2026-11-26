import { Router } from 'express';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  googleLoginSchema,
  loginSchema,
  resetPasswordSchema,
} from '@portal/shared';
import { env } from '../../config/env';
import { ah, ok } from '../../lib/http';
import { authenticate, ctxOf } from '../../middleware/auth';
import { limiter, validate } from '../../middleware/common';
import { audit } from '../../services/audit';
import { mailConfigured } from '../../services/mailer';
import * as auth from './auth.service';

export const authRouter = Router();

const loginIpLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 30,
  message: 'Too many sign-in attempts from this network. Try again in 15 minutes.',
});
const loginUserLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 10,
  message: 'Too many sign-in attempts for this account. Try again in 15 minutes.',
  key: (req) => `u:${String(req.body?.username ?? '').toLowerCase().slice(0, 120)}`,
});
const resetLimiter = limiter({ windowMs: 60 * 60_000, max: 5, message: 'Too many reset requests. Try again later.' });

/** Public configuration the login screen needs. Contains no secrets. */
authRouter.get('/config', (_req, res) => {
  ok(res, { googleClientId: env.GOOGLE_CLIENT_ID || null, passwordResetByEmail: mailConfigured() });
});

/** Issues the double-submit CSRF cookie so the SPA can make its first POST. */
authRouter.get('/csrf', (_req, res) => ok(res, { csrfToken: auth.issueCsrfCookie(res) }));

authRouter.post(
  '/login',
  loginIpLimiter,
  loginUserLimiter,
  validate(loginSchema),
  ah(async (req, res) => {
    const user = await auth.loginWithPassword(req, res, req.body);
    req.ctx = auth.contextFromSessionUser(user);
    await audit(req, { action: 'auth.login', targetType: 'User', targetId: user.id });
    ok(res, { user });
  }),
);

authRouter.post(
  '/google',
  loginIpLimiter,
  validate(googleLoginSchema),
  ah(async (req, res) => {
    const user = await auth.loginWithGoogle(req, res, req.body);
    req.ctx = auth.contextFromSessionUser(user);
    await audit(req, { action: 'auth.login_google', targetType: 'User', targetId: user.id });
    ok(res, { user });
  }),
);

authRouter.post(
  '/refresh',
  ah(async (req, res) => ok(res, { user: await auth.refreshSession(req, res) })),
);

authRouter.post(
  '/logout',
  ah(async (req, res) => {
    await auth.logout(req, res);
    ok(res, { success: true });
  }),
);

authRouter.get(
  '/me',
  authenticate,
  ah(async (req, res) => ok(res, { user: await auth.sessionUser(ctxOf(req).userId) })),
);

authRouter.post(
  '/change-password',
  authenticate,
  validate(changePasswordSchema),
  ah(async (req, res) => {
    await auth.changePassword(ctxOf(req).userId, req.body.currentPassword, req.body.password);
    await audit(req, { action: 'auth.password_changed', targetType: 'User', targetId: ctxOf(req).userId });
    ok(res, { user: await auth.sessionUser(ctxOf(req).userId) });
  }),
);

authRouter.post(
  '/forgot-password',
  resetLimiter,
  validate(forgotPasswordSchema),
  ah(async (req, res) => {
    await auth.requestPasswordReset(req.body.username);
    ok(res, {
      message:
        'If this account has an email address on file, a reset link has been sent. Otherwise, contact your institution administrator to reset your password.',
    });
  }),
);

authRouter.post(
  '/reset-password',
  resetLimiter,
  validate(resetPasswordSchema),
  ah(async (req, res) => ok(res, await auth.completeTokenFlow('reset', req.body.token, req.body.password))),
);

authRouter.post(
  '/accept-invite',
  resetLimiter,
  validate(resetPasswordSchema),
  ah(async (req, res) => ok(res, await auth.completeTokenFlow('invite', req.body.token, req.body.password))),
);
