import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../lib/prisma';
import { redis } from '../../lib/redis';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/healthz', async () => ({ status: 'ok' })); // liveness
  app.get('/readyz', async (_req, reply) => {
    try {
      await Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping()]);
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
};
