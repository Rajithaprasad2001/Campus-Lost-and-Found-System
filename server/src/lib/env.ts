import 'dotenv/config';
import { z } from 'zod';
import { BUILD_VERSION } from '../buildInfo.js';
// Treat VAR= (empty) as unset, as hosting dashboards and .env files often leave keys blank.
const blank = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(value => value === '' ? undefined : value, schema);
const schema = z.object({
  NODE_ENV: z.enum(['development','test','production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  CLIENT_URL: z.string().url().default('http://localhost:5173'),
  ALLOWED_EMAIL_DOMAINS: z.string().default('engug.ruh.ac.lk'),
  SMTP_HOST: z.string().optional(), SMTP_PORT: z.coerce.number().optional(),
  SMTP_SECURE: z.string().default('false'), SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(), SMTP_FROM: z.string().optional(),
  // Email delivery. brevo = Brevo HTTPS API (production),
  // smtp = the SMTP_* settings above, none = no delivery (dev prints the link; production refuses).
  // When unset: smtp if SMTP_HOST is set, otherwise none (keeps local behaviour unchanged).
  EMAIL_PROVIDER: blank(z.enum(['brevo','smtp','none']).optional()),
  BREVO_API_KEY: blank(z.string().optional()),
  EMAIL_FROM_ADDRESS: blank(z.string().email().optional()),
  EMAIL_FROM_NAME: blank(z.string().default('Campus Lost & Found')),
  EMAIL_TIMEOUT_MS: blank(z.coerce.number().int().min(1000).max(60000).default(10000)),
  // Deployment settings (all optional; defaults keep local behaviour unchanged).
  // Comma-separated extra origins allowed for CORS / write requests besides CLIENT_URL.
  CORS_ORIGINS: z.string().default(''),
  // Number of reverse-proxy hops in front of Express (Vercel = 1). 0 = do not trust proxy headers.
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  // Per-image upload limit in bytes, and the total image storage budget kept in PostgreSQL.
  MAX_IMAGE_BYTES: z.coerce.number().int().positive().max(5 * 1024 * 1024).default(1024 * 1024),
  IMAGE_STORAGE_BUDGET_MB: z.coerce.number().int().positive().default(500),
  // Build identifier reported by the health endpoint. Docker sets it from the git SHA;
  // on Vercel it is unset and the version written into dist/buildInfo.js at build time is used.
  APP_VERSION: blank(z.string().optional())
}).superRefine((value, ctx) => {
  if (value.EMAIL_PROVIDER === 'brevo') {
    if (!value.BREVO_API_KEY) ctx.addIssue({ code: 'custom', path: ['BREVO_API_KEY'], message: 'Required when EMAIL_PROVIDER=brevo' });
    if (!value.EMAIL_FROM_ADDRESS) ctx.addIssue({ code: 'custom', path: ['EMAIL_FROM_ADDRESS'], message: 'Required when EMAIL_PROVIDER=brevo' });
  }
  if (value.EMAIL_PROVIDER === 'smtp' && !value.SMTP_HOST) ctx.addIssue({ code: 'custom', path: ['SMTP_HOST'], message: 'Required when EMAIL_PROVIDER=smtp' });
});
export const env = schema.parse(process.env);
export const appVersion = env.APP_VERSION ?? BUILD_VERSION;
export const emailProvider = env.EMAIL_PROVIDER ?? (env.SMTP_HOST ? 'smtp' : 'none');
// Origins allowed to call the API with credentials. Same-origin deployments only
// need CLIENT_URL; local Vite dev origins are added outside production.
export const allowedOrigins = Array.from(new Set([
  env.CLIENT_URL,
  ...env.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean),
  ...(env.NODE_ENV === 'production' ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173'])
].map(origin => origin.replace(/\/+$/, ''))));
export const allowedDomains = env.ALLOWED_EMAIL_DOMAINS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
export const isUniversityEmail = (address: string) => {
  const parts = address.trim().toLowerCase().split('@');
  return parts.length === 2 && allowedDomains.includes(parts[1]);
};
