import type { FulfillmentType } from '@prisma/client';
import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import type { AuthenticatedStaff } from '../../types/fastify';
import { recordAudit } from '../audit/audit.service';
import { createOrderIdempotent, orderInclude, type OrderItemInput } from '../orders/order.service';
import { serializeOrder } from '../orders/order-admin.service';
import type { Discount } from '../orders/pricing';
import { recordPosPayments, type PosPaymentInput } from '../payments/payments.service';
import { currentShift } from './shift.service';

export interface PosOrderInput {
  items: OrderItemInput[];
  discount?: Discount;
  fulfillment: FulfillmentType;
  notes?: string;
  hold: boolean;
  payments: PosPaymentInput[];
  idempotencyKey?: string;
}

export const posService = {
  /** Hold = save the cart (no stock, no payment). Otherwise: price, reserve stock, take payment, all in ONE transaction. */
  async checkout(staff: AuthenticatedStaff, input: PosOrderInput, ip: string, canOverride: boolean) {
    if (input.hold) {
      const r = await createOrderIdempotent(
        {
          channel: 'POS', fulfillment: input.fulfillment, status: 'HELD', items: input.items, discount: input.discount,
          reserveStock: false, allowOverride: canOverride, notes: input.notes, cashierId: staff.id,
        },
        async (_tx, c) => ({ order: c.order }),
      );
      return serializeOrder(r.order);
    }

    const shift = await currentShift(staff.id);
    if (!shift) throw Errors.conflict('NO_OPEN_SHIFT', 'Open a shift before taking payments');

    const result = await createOrderIdempotent(
      {
        channel: 'POS', fulfillment: input.fulfillment, status: 'PENDING', items: input.items, discount: input.discount,
        reserveStock: true, allowOverride: canOverride, notes: input.notes, cashierId: staff.id, shiftId: shift.id,
        idempotencyKey: input.idempotencyKey ? `pos:${staff.id}:${input.idempotencyKey}` : undefined,
      },
      async (tx, c) => {
        if (c.order.totalCents > 0) await recordPosPayments(tx, c.order, shift.id, input.payments);
        if (c.overrides.length > 0 || input.discount) {
          await recordAudit(tx, {
            actorType: 'STAFF', actorId: staff.id, action: c.overrides.length ? 'order.price_override' : 'order.discount',
            entityType: 'Order', entityId: c.order.id,
            metadata: { orderNumber: c.order.orderNumber, overrides: c.overrides, discount: input.discount ?? null, discountCents: c.order.discountCents }, ip,
          });
        }
        return { order: await tx.order.findUniqueOrThrow({ where: { id: c.order.id }, include: orderInclude }) };
      },
    );
    return serializeOrder(result.order);
  },

  async listHeld() {
    const rows = await prisma.order.findMany({ where: { status: 'HELD' }, include: orderInclude, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map(serializeOrder);
  },

  async discardHeld(id: string) {
    const r = await prisma.order.deleteMany({ where: { id, status: 'HELD' } }); // cascades to items; held carts hold no stock/payments
    if (r.count !== 1) throw Errors.notFound('Held order');
  },
};
