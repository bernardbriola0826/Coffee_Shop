import { Prisma } from '@prisma/client';
import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import type { AuthenticatedStaff } from '../../types/fastify';
import { recordAudit } from '../audit/audit.service';
import { can } from '../rbac/permissions';

export const currentShift = (staffId: string) =>
  prisma.shift.findFirst({ where: { openedById: staffId, status: 'OPEN' }, include: { register: true } });

/** Drawer maths: float + cash sales - cash refunds paid out during the shift = expected cash. */
export async function shiftSummary(shiftId: string) {
  const shift = await prisma.shift.findUnique({ where: { id: shiftId }, include: { register: true, openedBy: { select: { name: true } } } });
  if (!shift) throw Errors.notFound('Shift');
  const paidStatuses = ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as const;
  const [byMethod, orders, cashRefunds] = await Promise.all([
    prisma.payment.groupBy({ by: ['method'], where: { shiftId, status: { in: [...paidStatuses] } }, _sum: { amountCents: true }, _count: true }),
    prisma.order.count({ where: { shiftId, status: { notIn: ['HELD', 'CANCELLED', 'PENDING_PAYMENT'] } } }),
    prisma.refund.aggregate({
      where: { createdAt: { gte: shift.openedAt, lte: shift.closedAt ?? new Date() }, payment: { method: 'CASH' } },
      _sum: { amountCents: true },
    }),
  ]);
  const sales = Object.fromEntries(byMethod.map((m) => [m.method, { amountCents: m._sum.amountCents ?? 0, count: m._count }]));
  const cashSales = sales.CASH?.amountCents ?? 0;
  const cashRefundsCents = cashRefunds._sum.amountCents ?? 0;
  return {
    shift: { id: shift.id, status: shift.status, register: shift.register.name, openedBy: shift.openedBy.name, openedAt: shift.openedAt, closedAt: shift.closedAt, openingFloatCents: shift.openingFloatCents, countedCashCents: shift.countedCashCents, notes: shift.notes },
    orders,
    sales,
    totalSalesCents: Object.values(sales).reduce((a, s) => a + s.amountCents, 0),
    cashRefundsCents,
    expectedCashCents: shift.openingFloatCents + cashSales - cashRefundsCents,
  };
}

export const shiftService = {
  async open(actor: AuthenticatedStaff, registerId: string, openingFloatCents: number, ip: string) {
    if (await currentShift(actor.id)) throw Errors.conflict('SHIFT_ALREADY_OPEN', 'You already have an open shift');
    try {
      return await prisma.$transaction(async (tx) => {
        const reg = await tx.register.findFirst({ where: { id: registerId, isActive: true } });
        if (!reg) throw Errors.notFound('Register');
        if (await tx.shift.findFirst({ where: { registerId, status: 'OPEN' } })) throw Errors.conflict('REGISTER_IN_USE', 'That register already has an open shift');
        const s = await tx.shift.create({ data: { registerId, openedById: actor.id, openingFloatCents } });
        await recordAudit(tx, { actorType: 'STAFF', actorId: actor.id, action: 'shift.open', entityType: 'Shift', entityId: s.id, metadata: { register: reg.name, openingFloatCents }, ip });
        return s;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('REGISTER_IN_USE', 'That register already has an open shift');
      throw e;
    }
  },

  async close(actor: AuthenticatedStaff, shiftId: string, countedCashCents: number, notes: string | undefined, ip: string) {
    const shift = await prisma.shift.findUnique({ where: { id: shiftId } });
    if (!shift) throw Errors.notFound('Shift');
    if (shift.status !== 'OPEN') throw Errors.conflict('SHIFT_CLOSED', 'This shift is already closed');
    if (shift.openedById !== actor.id && !can(actor.role, 'price:override')) throw Errors.forbidden('NOT_YOUR_SHIFT', 'Only the cashier or a manager can close this shift');

    const before = await shiftSummary(shiftId);
    await prisma.$transaction(async (tx) => {
      const r = await tx.shift.updateMany({
        where: { id: shiftId, status: 'OPEN' },
        data: { status: 'CLOSED', closedAt: new Date(), closedById: actor.id, countedCashCents, expectedCashCents: before.expectedCashCents, notes },
      });
      if (r.count !== 1) throw Errors.conflict('SHIFT_CLOSED', 'This shift is already closed');
      await recordAudit(tx, {
        actorType: 'STAFF', actorId: actor.id, action: 'shift.close', entityType: 'Shift', entityId: shiftId,
        metadata: { expectedCashCents: before.expectedCashCents, countedCashCents, varianceCents: countedCashCents - before.expectedCashCents }, ip,
      });
    });
    const summary = await shiftSummary(shiftId);
    return { ...summary, varianceCents: countedCashCents - before.expectedCashCents };
  },
};
