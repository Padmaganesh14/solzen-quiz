import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Router } from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { corsOrigins } from './config/env';
import { logger } from './lib/logger';
import { apiLimiter, csrfProtect, errorHandler, notFoundHandler, requestId, sanitize } from './middleware/common';
import { authRouter } from './modules/auth/auth.routes';
import { featureRouters } from './modules';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Render and Vercel sit behind one proxy hop; needed for correct client IPs in rate limiting.
  app.set('trust proxy', 1);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId ?? '',
      autoLogging: { ignore: (req) => req.url === '/health' },
      serializers: { req: (req) => ({ id: req.id, method: req.method, url: req.url }) },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || corsOrigins.includes(origin.replace(/\/$/, ''))) return cb(null, true);
        cb(null, false);
      },
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id', 'Idempotency-Key', 'X-Exam-Session'],
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(sanitize);

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  // This is an API-only service; the root answers so a visit to the bare URL doesn't look like an outage.
  app.get('/', (_req, res) => res.json({ service: 'Solzen API', status: 'ok', health: '/health', api: '/api' }));

  const api = Router();
  api.use(apiLimiter);
  api.use(csrfProtect);
  api.use('/auth', authRouter);
  for (const [path, router] of featureRouters) api.use(path, router);
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
