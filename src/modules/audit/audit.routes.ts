import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { requirePermission, requireStaff } from '../auth/guards';
import { computeAuditHash, GENESIS_HASH } from './audit.canonical';

export const auditRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireStaff);
  app.addHook('preHandler', requirePermission('audit:view'));

  app.get('/', async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.string().regex(/^\d+$/).optional(), action: z.string().max(60).optional() }).parse(req.query);
    const rows = await prisma.auditLog.findMany({
      where: { ...(q.before ? { id: { lt: BigInt(q.before) } } : {}), ...(q.action ? { action: { startsWith: q.action } } : {}) },
      orderBy: { id: 'desc' }, take: q.limit,
    });
    const actorIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
    const names = new Map((await prisma.staffUser.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return {
      data: rows.map((r) => ({
        id: String(r.id), createdAt: r.createdAt, action: r.action, actorType: r.actorType, actor: r.actorId ? names.get(r.actorId) ?? r.actorId : null,
        entityType: r.entityType, entityId: r.entityId, metadata: r.metadata, ip: r.ip, hash: r.hash.slice(0, 12),
      })),
    };
  });

  /** Recomputes the whole hash chain. Any edited, deleted or reordered row breaks it. */
  app.get('/verify', async () => {
    let prev = GENESIS_HASH;
    let cursor = 0n;
    let checked = 0;
    for (;;) {
      const rows = await prisma.auditLog.findMany({ where: { id: { gt: cursor } }, orderBy: { id: 'asc' }, take: 500 });
      if (rows.length === 0) break;
      for (const r of rows) {
        const expected = computeAuditHash(prev, {
          actorType: r.actorType, actorId: r.actorId, action: r.action, entityType: r.entityType, entityId: r.entityId,
          metadata: r.metadata ?? null, ip: r.ip, createdAt: r.createdAt.toISOString(),
        });
        if (r.prevHash !== prev || r.hash !== expected) return { data: { ok: false, checked, brokenAtId: String(r.id) } };
        prev = r.hash;
        cursor = r.id;
        checked++;
      }
    }
    return { data: { ok: true, checked } };
  });
};
