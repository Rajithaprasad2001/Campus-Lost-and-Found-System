import 'dotenv/config';
import { z } from 'zod';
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
  // Deployment settings (all optional; defaults keep local behaviour unchanged).
  // Comma-separated extra origins allowed for CORS / write requests besides CLIENT_URL.
  CORS_ORIGINS: z.string().default(''),
  // Number of reverse-proxy hops in front of Express (Vercel -> Render = 2). 0 = do not trust proxy headers.
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  // Per-image upload limit in bytes, and the total image storage budget kept in PostgreSQL.
  MAX_IMAGE_BYTES: z.coerce.number().int().positive().max(5 * 1024 * 1024).default(1024 * 1024),
  IMAGE_STORAGE_BUDGET_MB: z.coerce.number().int().positive().default(500),
  // Build identifier reported by the health endpoint (set from the git SHA in CI).
  APP_VERSION: z.string().default('dev')
});
export const env = schema.parse(process.env);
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
