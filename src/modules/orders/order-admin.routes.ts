import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requirePermission, requireStaff } from '../auth/guards';
import { ACTIVE_STATUSES, orderAdminService } from './order-admin.service';

const STATUSES = ['HELD', 'PENDING_PAYMENT', 'PENDING', 'PREPARING', 'READY', 'COMPLETED', 'CANCELLED'] as const;
const idParam = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  status: z.string().optional(), // comma separated, or "active"
  channel: z.enum(['POS', 'ONLINE']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  q: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(300).default(100),
});

export const orderAdminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireStaff);

  app.get('/', { preHandler: [requirePermission('order:read')] }, async (req) => {
    const q = listQuery.parse(req.query);
    const statuses = q.status === 'active' ? ACTIVE_STATUSES : q.status ? z.array(z.enum(STATUSES)).parse(q.status.split(',')) : undefined;
    return { data: await orderAdminService.list({ statuses, channel: q.channel, from: q.from, to: q.to, orderNumber: q.q, limit: q.limit }) };
  });

  app.get('/:id', { preHandler: [requirePermission('order:read')] }, async (req) => ({ data: await orderAdminService.get(idParam.parse(req.params).id) }));

  app.patch('/:id/status', { preHandler: [requirePermission('order:update_status')] }, async (req) => {
    const { status } = z.object({ status: z.enum(['PREPARING', 'READY', 'COMPLETED']) }).strict().parse(req.body);
    return { data: await orderAdminService.transition(idParam.parse(req.params).id, status) };
  });

  const reason = z.string().trim().min(3).max(200);
  app.post('/:id/cancel', { preHandler: [requirePermission('order:void')] }, async (req) => {
    const { reason: r } = z.object({ reason }).strict().parse(req.body);
    return { data: await orderAdminService.cancel(req.staff!, idParam.parse(req.params).id, r, req.ip) };
  });

  app.post('/:id/refund', { preHandler: [requirePermission('order:refund')] }, async (req) => {
    const b = z.object({ amountCents: z.number().int().min(1).max(100_000_000), reason }).strict().parse(req.body);
    return { data: await orderAdminService.refund(req.staff!, idParam.parse(req.params).id, b.amountCents, b.reason, req.ip) };
  });
};
