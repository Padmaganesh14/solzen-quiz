import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    /** Interface to bind. 0.0.0.0 accepts connections from the hosting platform's router. */
    HOST: z.string().default('0.0.0.0'),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    APP_URL: z.string().url().default('http://localhost:5173'),
    MONGODB_URI: z.string().optional(),
    /** Optional comma-separated DNS servers for resolving mongodb+srv records (e.g. when the OS resolver refuses SRV lookups). */
    DNS_SERVERS: z.string().optional(),
    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    REFRESH_TOKEN_PEPPER: z.string().min(32, 'REFRESH_TOKEN_PEPPER must be at least 32 characters'),
    COOKIE_SECURE: bool,
    GOOGLE_CLIENT_ID: z.string().optional(),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_MODEL: z.string().default('gpt-4o-mini'),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
    /** Which provider generates questions and recommendations. */
    AI_PROVIDER: z.enum(['openai', 'gemini', 'mock']).default('openai'),
    /** Run Tesseract OCR on uploaded PDFs that have no text layer. On unless set to false/0. */
    OCR_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === undefined || v === '' || v === 'true' || v === '1'),
    /** mongodb (default): GridFS in the app database; local: instance disk (development); s3: any S3-compatible store. */
    STORAGE_DRIVER: z.enum(['local', 'mongodb', 's3']).default('mongodb'),
    LOCAL_STORAGE_DIR: z.string().default('uploads'),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default('auto'),
    S3_ENDPOINT: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('Solzen <no-reply@example.com>'),
    LOG_LEVEL: z.string().default('info'),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV !== 'production') return;
    if (v.AI_PROVIDER === 'mock') ctx.addIssue({ code: 'custom', path: ['AI_PROVIDER'], message: 'mock AI is not allowed in production' });
    if (v.AI_PROVIDER === 'gemini' && !v.GEMINI_API_KEY) ctx.addIssue({ code: 'custom', path: ['GEMINI_API_KEY'], message: 'GEMINI_API_KEY is required when AI_PROVIDER=gemini' });
    // Hosts like Render wipe the instance disk on every restart and deploy, so production needs durable storage.
    if (v.STORAGE_DRIVER === 'local') ctx.addIssue({ code: 'custom', path: ['STORAGE_DRIVER'], message: 'local storage is not allowed in production (files are lost on restart); use mongodb or s3' });
    if (v.STORAGE_DRIVER === 's3' && !v.S3_BUCKET) ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'S3_BUCKET is required when STORAGE_DRIVER=s3' });
    if (!v.COOKIE_SECURE) ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'COOKIE_SECURE must be true in production' });
    if (!v.MONGODB_URI) ctx.addIssue({ code: 'custom', path: ['MONGODB_URI'], message: 'MONGODB_URI is required' });
    // The defaults point at localhost; production must name the deployed frontend explicitly.
    if (!process.env.CORS_ORIGINS?.trim()) ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'CORS_ORIGINS must list the frontend origin(s) in production' });
    if (v.CORS_ORIGINS.split(',').some((o) => o.trim() === '*')) ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'a wildcard origin is not allowed in production' });
    if (!process.env.APP_URL?.trim()) ctx.addIssue({ code: 'custom', path: ['APP_URL'], message: 'APP_URL must be the public frontend URL in production' });
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // eslint-disable-next-line no-console
  console.error(`Invalid server environment configuration:\n${issues}`);
  process.exit(1);
}

export const env = parsed.data;
export const corsOrigins = env.CORS_ORIGINS.split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
