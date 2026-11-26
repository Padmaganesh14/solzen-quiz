import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Wraps async route handlers so rejected promises reach the error middleware. */
export function ah<R extends Request = Request>(
  fn: (req: R, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    fn(req as R, res, next).catch(next);
  };
}

export function ok(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ data });
}

export function paginate(page: number, pageSize: number) {
  return { skip: (page - 1) * pageSize, limit: pageSize };
}

export function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
