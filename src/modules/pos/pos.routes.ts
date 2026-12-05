import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { getCatalog } from '../catalog/catalog.service';
import { requirePermission, requireStaff } from '../auth/guards';
import { buildCart } from '../orders/order.service';
import { discountSchema, itemSchema } from '../orders/order.schemas';
import { orderAdminService } from '../orders/order-admin.service';
import { can } from '../rbac/permissions';
import { posService } from './pos.service';
import { currentShift, shiftService, shiftSummary } from './shift.service';

const fulfillment = z.enum(['DINE_IN', 'TAKEAWAY']).default('TAKEAWAY');
const quoteBody = z.object({ items: z.array(itemSchema).min(1).max(100), discount: discountSchema.optional() }).strict();
const paymentSchema = z
  .object({ method: z.enum(['CASH', 'CARD', 'WALLET']), amountCents: z.number().int().min(1).max(100_000_000), tenderedCents: z.number().int().min(1).max(100_000_000).optional() })
  .strict()
  .refine((p) => p.method === 'CASH' || p.tenderedCents === undefined, { message: 'tenderedCents is only for cash' });
const orderBody = z
  .object({
    items: z.array(itemSchema).min(1).max(100),
    discount: discountSchema.optional(),
    fulfillment,
    notes: z.string().trim().max(300).optional(),
    hold: z.boolean().default(false),
    payments: z.array(paymentSchema).max(6).default([]),
    idempotencyKey: z.string().min(16).max(80).regex(/^[A-Za-z0-9_-]+$/).optional(),
  })
  .strict();
const idParam = z.object({ id: z.string().uuid() });

export const posRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireStaff);
  const sell = requirePermission('order:create');
  const shiftPerm = requirePermission('shift:manage');

  app.get('/catalog', { preHandler: [sell] }, async () => ({ data: await getCatalog({ online: false }) }));

  // Authoritative totals for the cart on screen (same engine that charges the sale).
  app.post('/quote', { preHandler: [sell] }, async (req) => {
    const b = quoteBody.parse(req.body);
    const cart = await buildCart(prisma, { channel: 'POS', items: b.items, discount: b.discount, allowOverride: can(req.staff!.role, 'price:override') });
    return { data: { priced: cart.priced, unavailable: cart.unavailable } };
  });

  app.post('/orders', { preHandler: [sell] }, async (req, reply) => {
    const b = orderBody.parse(req.body);
    if (!b.hold && !can(req.staff!.role, 'payment:take')) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Insufficient permissions', requestId: req.id } });
    const order = await posService.checkout(req.staff!, b, req.ip, can(req.staff!.role, 'price:override'));
    return reply.code(201).send({ data: order });
  });

  app.get('/orders/held', { preHandler: [sell] }, async () => ({ data: await posService.listHeld() }));
  app.delete('/orders/:id', { preHandler: [sell] }, async (req, reply) => {
    await posService.discardHeld(idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.get('/orders/:id', { preHandler: [requirePermission('order:read')] }, async (req) => ({ data: await orderAdminService.get(idParam.parse(req.params).id) }));

  // ── registers & shifts
  app.get('/registers', { preHandler: [shiftPerm] }, async () => ({ data: await prisma.register.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }) }));

  app.get('/shift/current', { preHandler: [shiftPerm] }, async (req) => {
    const s = await currentShift(req.staff!.id);
    return { data: s ? await shiftSummary(s.id) : null };
  });
  app.post('/shift/open', { preHandler: [shiftPerm] }, async (req, reply) => {
    const b = z.object({ registerId: z.string().uuid(), openingFloatCents: z.number().int().min(0).max(100_000_000) }).strict().parse(req.body);
    const s = await shiftService.open(req.staff!, b.registerId, b.openingFloatCents, req.ip);
    return reply.code(201).send({ data: await shiftSummary(s.id) });
  });
  app.post('/shift/close', { preHandler: [shiftPerm] }, async (req) => {
    const b = z.object({ countedCashCents: z.number().int().min(0).max(1_000_000_000), notes: z.string().trim().max(300).optional() }).strict().parse(req.body);
    const s = await currentShift(req.staff!.id);
    if (!s) return { data: null };
    return { data: await shiftService.close(req.staff!, s.id, b.countedCashCents, b.notes, req.ip) };
  });
};
