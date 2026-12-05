import { describe, expect, it, beforeAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

describe('static UI hosting', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: 'x', REDIS_URL: 'x', CORS_ORIGINS: 'http://localhost:3000' });
    const { uiRoutes } = await import('../src/modules/ui/ui.routes');
    app = Fastify();
    await app.register(uiRoutes);
  });

  it('serves each app shell with a strict CSP (no inline script allowed)', async () => {
    for (const path of ['/', '/admin', '/pos']) {
      const r = await app.inject({ url: path });
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(String(r.headers['content-security-policy'])).toContain("script-src 'self'");
      expect(String(r.headers['content-security-policy'])).not.toContain('unsafe-inline');
      expect(r.body).not.toMatch(/<script(?![^>]*src=)/i); // no inline scripts in the markup
    }
  });
  it('serves scripts and styles', async () => {
    expect((await app.inject({ url: '/assets/shared/ui.js' })).headers['content-type']).toContain('javascript');
    expect((await app.inject({ url: '/assets/shared/app.css' })).headers['content-type']).toContain('css');
  });
  it('blocks path traversal and unknown files', async () => {
    for (const url of ['/assets/%2e%2e/package.json', '/assets/shared/..%2f..%2fpackage.json', '/assets/shared/missing.js', '/assets/shared/.env', '/assets/src/app.ts']) {
      expect((await app.inject({ url })).statusCode).toBe(404);
    }
  });
});
