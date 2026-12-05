import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// Boots the REAL app (all routes, hooks, error handler) with Redis/Postgres/rate-limit stubbed out.
vi.mock('../src/lib/redis', () => ({ redis: { ping: async () => 'PONG', get: async () => null, quit: async () => 'OK' } }));
vi.mock('../src/lib/prisma', () => ({ prisma: { $queryRaw: async () => [1], $disconnect: async () => undefined } }));
vi.mock('@fastify/rate-limit', () => {
  const plugin = async () => undefined;
  (plugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
  return { default: plugin };
});

describe('application boot', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: 'x', REDIS_URL: 'x', NODE_ENV: 'test', LOG_LEVEL: 'fatal' });
    const { buildApp } = await import('../src/app');
    app = await buildApp();
    await app.ready();
  });

  it('registers every route without conflicts', () => {
    const must: [string, string][] = [
      ['POST', '/api/pos/orders'], ['POST', '/api/pos/shift/open'], ['POST', '/api/storefront/checkout'], ['POST', '/api/webhooks/payments'],
      ['PATCH', '/api/admin/orders/:id/status'], ['POST', '/api/admin/orders/:id/refund'], ['GET', '/api/admin/reports/summary'],
      ['POST', '/api/admin/products'], ['PATCH', '/api/admin/staff/:id/role'], ['GET', '/api/admin/audit/verify'], ['POST', '/api/staff/auth/pin-switch'],
    ];
    for (const [method, url] of must) expect(app.hasRoute({ method: method as 'GET', url }), `${method} ${url}`).toBe(true);
  });
  it('health, config and the three app shells respond', async () => {
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/readyz')).json()).toEqual({ status: 'ready' });
    expect((await app.inject('/api/public/config')).json().data.storeName).toBeTruthy();
    for (const p of ['/', '/admin', '/pos']) expect((await app.inject(p)).statusCode).toBe(200);
  });
  it('staff endpoints reject anonymous callers with 401', async () => {
    for (const url of ['/api/admin/staff', '/api/admin/orders', '/api/admin/reports/summary?from=2026-01-01&to=2026-01-02', '/api/admin/audit', '/api/pos/catalog', '/api/staff/auth/me']) {
      const r = await app.inject(url);
      expect(r.statusCode, url).toBe(401);
      expect(r.json().error.code).toBe('UNAUTHENTICATED');
    }
  });
  it('a customer-cookie alone never authenticates on staff endpoints', async () => {
    const r = await app.inject({ url: '/api/admin/staff', headers: { cookie: 'cust_sid=abc; __Host-cust_sid=abc' } });
    expect(r.statusCode).toBe(401);
  });
  it('blocks cross-site writes but accepts same-origin ones', async () => {
    const evil = await app.inject({ method: 'POST', url: '/api/staff/auth/login', headers: { origin: 'https://evil.example', host: 'shop.example' }, payload: { email: 'a@b.co', password: 'x' } });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().error.code).toBe('ORIGIN_NOT_ALLOWED');
    const same = await app.inject({ method: 'POST', url: '/api/staff/auth/login', headers: { origin: 'https://shop.example', host: 'shop.example' }, payload: {} });
    expect(same.statusCode).toBe(400); // passed the origin check, then failed validation
  });
  it('webhook rejects unsigned and wrongly signed payloads', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/webhooks/payments', headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=bad' }, payload: '{"id":"evt_1"}' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('INVALID_SIGNATURE');
  });
  it('unknown routes return the JSON 404 envelope', async () => {
    const r = await app.inject('/api/nope');
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('NOT_FOUND');
  });
  it('sets security headers on API responses', async () => {
    const r = await app.inject('/api/public/config');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
  });
});
