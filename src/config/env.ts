import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');
const int = (def: number) => z.coerce.number().int().positive().default(def);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000') // same-origin requests are always allowed; this is only for extra front-ends
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),
  TRUST_PROXY: bool, // forced on automatically when running on Render (RENDER=true)
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  STAFF_SESSION_IDLE_SECONDS: int(60 * 60 * 8),
  STAFF_SESSION_ABSOLUTE_SECONDS: int(60 * 60 * 12),
  CUSTOMER_SESSION_IDLE_SECONDS: int(60 * 60 * 24 * 7),
  CUSTOMER_SESSION_ABSOLUTE_SECONDS: int(60 * 60 * 24 * 30),
  LOGIN_MAX_ATTEMPTS: int(5),
  LOGIN_LOCKOUT_SECONDS: int(900),

  STORE_NAME: z.string().min(1).default('My Store'),
  CURRENCY: z.string().length(3).default('PHP'),
  CURRENCY_LOCALE: z.string().default('en-PH'),
  REPORT_TIMEZONE: z.string().default('Asia/Manila'),
  DELIVERY_FEE_CENTS: z.coerce.number().int().min(0).default(5000),
  MIN_LEAD_MINUTES: int(15),
  PENDING_PAYMENT_TTL_MINUTES: int(15),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16).default('dev-only-webhook-secret'),

  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(12).optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Fail fast at boot; never start with partial configuration.
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = { ...parsed.data, TRUST_PROXY: parsed.data.TRUST_PROXY || process.env.RENDER === 'true' };
if (env.NODE_ENV === 'production' && env.PAYMENT_WEBHOOK_SECRET === 'dev-only-webhook-secret') {
  console.error('PAYMENT_WEBHOOK_SECRET must be set in production');
  process.exit(1);
}
export const isProd = env.NODE_ENV === 'production';
