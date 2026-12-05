import type { OrderChannel, OrderStatus, Prisma } from '@prisma/client';
import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import type { AuthenticatedStaff } from '../../types/fastify';
import { recordAudit } from '../audit/audit.service';
import { refundAcrossPayments, refundableCents } from '../payments/payments.service';
import { orderInclude, restockOrder, type FullOrder } from './order.service';

/** Shape sent to staff UIs: no idempotency key / token hash, plus computed paid/refunded totals. */
export function serializeOrder(o: FullOrder) {
  const { idempotencyKey: _k, trackingTokenHash: _t, ...rest } = o;
  const paid = o.payments.filter((p) => ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(p.status)).reduce((a, p) => a + p.amountCents, 0);
  const refunded = o.payments.reduce((a, p) => a + p.refunds.reduce((x, r) => x + r.amountCents, 0), 0);
  return { ...rest, paidCents: paid, refundedCents: refunded, refundableCents: refundableCents(o.payments) };
}

const NEXT: Partial<Record<OrderStatus, OrderStatus[]>> = {
  PENDING: ['PREPARING', 'READY', 'COMPLETED'],
  PREPARING: ['READY', 'COMPLETED'],
  READY: ['COMPLETED'],
};
const CANCELLABLE: OrderStatus[] = ['PENDING_PAYMENT', 'PENDING', 'PREPARING', 'READY'];

export const ACTIVE_STATUSES: OrderStatus[] = ['PENDING_PAYMENT', 'PENDING', 'PREPARING', 'READY'];

export const orderAdminService = {
  async list(f: { statuses?: OrderStatus[]; channel?: OrderChannel; from?: Date; to?: Date; orderNumber?: number; limit: number }) {
    const where: Prisma.OrderWhereInput = {
      status: f.statuses ? { in: f.statuses } : { notIn: ['HELD'] },
      ...(f.channel ? { channel: f.channel } : {}),
      ...(f.orderNumber ? { orderNumber: f.orderNumber } : {}),
      ...(f.from || f.to ? { createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) } } : {}),
    };
    const rows = await prisma.order.findMany({ where, include: orderInclude, orderBy: { createdAt: 'desc' }, take: f.limit });
    return rows.map(serializeOrder);
  },

  async get(id: string) {
    const o = await prisma.order.findUnique({ where: { id }, include: orderInclude });
    if (!o) throw Errors.notFound('Order');
    return serializeOrder(o);
  },

  async transition(id: string, to: OrderStatus) {
    const o = await prisma.order.findUnique({ where: { id }, select: { status: true } });
    if (!o) throw Errors.notFound('Order');
    if (!NEXT[o.status]?.includes(to)) throw Errors.conflict('INVALID_TRANSITION', `Cannot move an order from ${o.status} to ${to}`);
    // Guarded update: if two staff click at once, only one wins.
    const r = await prisma.order.updateMany({ where: { id, status: o.status }, data: { status: to } });
    if (r.count !== 1) throw Errors.conflict('STALE_STATUS', 'The order was just updated by someone else');
    return this.get(id);
  },

  /** Void/cancel: restocks, and automatically refunds anything that was paid. */
  async cancel(actor: AuthenticatedStaff, id: string, reason: string, ip: string) {
    await prisma.$transaction(async (tx) => {
      const o = await tx.order.findUnique({ where: { id }, include: { payments: { include: { refunds: true } } } });
      if (!o) throw Errors.notFound('Order');
      if (!CANCELLABLE.includes(o.status)) throw Errors.conflict('NOT_CANCELLABLE', `A ${o.status} order cannot be cancelled. Use a refund instead.`);
      const r = await tx.order.updateMany({ where: { id, status: o.status }, data: { status: 'CANCELLED' } });
      if (r.count !== 1) throw Errors.conflict('STALE_STATUS', 'The order was just updated by someone else');
      if (o.status !== 'PENDING_PAYMENT' || o.payments.some((p) => p.status === 'SUCCEEDED')) await restockOrder(tx, id, 'VOID_RETURN', actor.id);
      await tx.payment.updateMany({ where: { orderId: id, status: 'PENDING' }, data: { status: 'FAILED' } });
      const refund = refundableCents(o.payments);
      if (refund > 0) await refundAcrossPayments(tx, id, refund, `Void: ${reason}`, actor.id);
      await recordAudit(tx, {
        actorType: 'STAFF', actorId: actor.id, action: 'order.void', entityType: 'Order', entityId: id,
        metadata: { orderNumber: o.orderNumber, reason, refundedCents: refund, previousStatus: o.status }, ip,
      });
    });
    return this.get(id);
  },

  async refund(actor: AuthenticatedStaff, id: string, amountCents: number, reason: string, ip: string) {
    await prisma.$transaction(async (tx) => {
      const o = await tx.order.findUnique({ where: { id }, include: { payments: { include: { refunds: true } } } });
      if (!o) throw Errors.notFound('Order');
      if (o.status === 'HELD' || o.status === 'PENDING_PAYMENT') throw Errors.conflict('NOT_REFUNDABLE', 'This order has not been paid');
      await refundAcrossPayments(tx, id, amountCents, `Refund: ${reason}`, actor.id);
      await recordAudit(tx, {
        actorType: 'STAFF', actorId: actor.id, action: 'order.refund', entityType: 'Order', entityId: id,
        metadata: { orderNumber: o.orderNumber, amountCents, reason }, ip,
      });
    });
    return this.get(id);
  },
};
