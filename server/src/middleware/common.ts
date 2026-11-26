import crypto from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { isTest } from '../config/env';
import { AppError, badRequest } from '../lib/errors';
import { safeEqual } from '../lib/crypto';
import { logger } from '../lib/logger';
import { CSRF_COOKIE } from './auth';

export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get('x-request-id');
  req.requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('x-request-id', req.requestId);
  next();
};

/** Strips keys starting with `$` or containing `.` to block MongoDB operator injection. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$') || k.includes('.')) continue;
      out[k] = scrub(v);
    }
    return out;
  }
  return value;
}

export const sanitize: RequestHandler = (req, _res, next) => {
  if (req.body) req.body = scrub(req.body);
  if (req.params) req.params = scrub(req.params) as Request['params'];
  // req.query is a getter in some Express versions; mutate in place.
  for (const key of Object.keys(req.query)) {
    if (key.startsWith('$') || key.includes('.')) delete (req.query as Record<string, unknown>)[key];
    else if (typeof req.query[key] === 'object') (req.query as Record<string, unknown>)[key] = undefined;
  }
  next();
};

/**
 * Double-submit CSRF protection: state-changing requests must echo the readable
 * `tp_csrf` cookie in the `X-CSRF-Token` header. Cross-site pages cannot read the cookie.
 */
export const csrfProtect: RequestHandler = (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const cookie = req.cookies?.[CSRF_COOKIE];
  const header = req.get('x-csrf-token');
  if (!cookie || !header || !safeEqual(cookie, header)) {
    return next(new AppError(403, 'CSRF', 'Security token missing or invalid. Refresh the page and try again.'));
  }
  next();
};

type Source = 'body' | 'query' | 'params';

/** Validates a request part and replaces it with the parsed (coerced, trimmed) value. */
export function validate<S extends ZodTypeAny>(schema: S, source: Source = 'body'): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) return next(result.error);
    if (source === 'query') {
      (req as Request & { validatedQuery?: unknown }).validatedQuery = result.data;
    } else {
      (req as unknown as Record<Source, unknown>)[source] = result.data;
    }
    next();
  };
}

export function queryOf<S extends ZodTypeAny>(req: Request, _schema: S): z.infer<S> {
  return (req as Request & { validatedQuery?: z.infer<S> }).validatedQuery as z.infer<S>;
}

export function idParam(req: Request, name = 'id'): mongoose.Types.ObjectId {
  const raw = req.params[name];
  if (!raw || !mongoose.isValidObjectId(raw) || !/^[a-f0-9]{24}$/i.test(raw)) throw badRequest('Invalid id');
  return new mongoose.Types.ObjectId(raw);
}

export const limiter = (opts: { windowMs: number; max: number; message?: string; key?: (req: Request) => string }) =>
  rateLimit({
    windowMs: opts.windowMs,
    limit: opts.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => isTest,
    keyGenerator: opts.key,
    handler: (_req, res) =>
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: opts.message ?? 'Too many requests. Please slow down.' } }),
  });

export const apiLimiter = limiter({ windowMs: 60_000, max: 300 });

export const notFoundHandler = (_req: Request, res: Response) =>
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } });

export const errorHandler: ErrorRequestHandler = (err, req, res, _next: NextFunction) => {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION',
        message: 'Some fields are invalid',
        fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
  }
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Upload is too large' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
  }
  if (err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Invalid identifier' } });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ error: { code: 'CONFLICT', message: 'A record with these details already exists' } });
  }
  logger.error({ err, requestId: req.requestId, path: req.path }, 'Unhandled error');
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.', requestId: req.requestId } });
};
