import type { FastifyPluginAsync } from 'fastify';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isProd } from '../../config/env';

const MIME: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8' };
const KEY = /^[a-z0-9_-]+\/[a-z0-9][a-z0-9_.-]*$/i; // exactly <dir>/<file>: no traversal possible
const ROOT = path.join(process.cwd(), 'public');

// Strict CSP for every page: only same-origin scripts/styles, no inline code, no framing, same-origin API calls only.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const cache = new Map<string, Buffer>();
function load(key: string): { body: Buffer; type: string } | null {
  const type = MIME[path.extname(key).toLowerCase()];
  if (!type || !KEY.test(key)) return null;
  if (isProd && cache.has(key)) return { body: cache.get(key)!, type };
  try {
    const body = readFileSync(path.join(ROOT, key));
    if (isProd) cache.set(key, body);
    return { body, type };
  } catch {
    return null;
  }
}

export const uiRoutes: FastifyPluginAsync = async (app) => {
  const page = (dir: string) => async (_req: unknown, reply: import('fastify').FastifyReply) => {
    const f = load(`${dir}/index.html`);
    if (!f) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Page not found' } });
    return reply.header('content-security-policy', PAGE_CSP).type(f.type).send(f.body);
  };
  app.get('/', page('store'));
  app.get('/admin', page('admin'));
  app.get('/admin/', page('admin'));
  app.get('/pos', page('pos'));
  app.get('/pos/', page('pos'));

  app.get('/assets/:dir/:file', async (req, reply) => {
    const { dir, file } = req.params as { dir: string; file: string };
    const f = load(`${dir}/${file}`);
    if (!f) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Asset not found' } });
    return reply.type(f.type).send(f.body);
  });
};
