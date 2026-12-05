import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { env } from '../config/env';
import { Errors } from '../lib/errors';
import { redis } from '../lib/redis';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function registerSecurity(app: FastifyInstance): Promise<void> {
  // JSON API: lock everything down. (The Next.js front-ends set their own page CSP.)
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
  });

  await app.register(cors, {
    origin: env.CORS_ORIGINS, // exact allow-list, never "*" with credentials
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'x-csrf-token', 'idempotency-key'],
    maxAge: 600,
  });

  await app.register(cookie);

  // Global limiter, shared across instances through Redis. Auth routes add stricter per-route limits.
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute', redis, nameSpace: 'rl:' });

  // CSRF layer 1: browsers send Origin on cross-site state-changing requests; reject unknown origins.
  // Layer 2 (per-session CSRF token header) is enforced in the auth guards.
  app.addHook('onRequest', async (req) => {
    const origin = req.headers.origin;
    if (!UNSAFE_METHODS.has(req.method) || !origin) return;
    let host = '';
    try { host = new URL(origin).host; } catch { /* malformed Origin is rejected below */ }
    // Same-origin (the built-in /admin, /pos and storefront) or an explicitly allowed extra front-end.
    if ((host && host === req.hostname) || env.CORS_ORIGINS.includes(origin)) return;
    throw Errors.forbidden('ORIGIN_NOT_ALLOWED', 'Origin not allowed');
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store'); // authenticated JSON must never be cached
  });
}
