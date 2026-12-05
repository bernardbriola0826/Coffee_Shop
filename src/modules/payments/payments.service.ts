import type { PaymentMethod, Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { randomToken } from '../../lib/crypto';
import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { recordAudit } from '../audit/audit.service';
import { restockOrder } from '../orders/order.service';

type Db = Prisma.TransactionClient;

// ───────────── in-store payments ─────────────
export interface PosPaymentInput {
  method: PaymentMethod;
  amountCents: number;
  tenderedCents?: number; // cash handed over
}

/**
 * Cash: the amount applied is capped at what is still owed and the rest is change.
 * Card/wallet (external terminal): must not exceed what is owed. Split payments are applied in order.
 * The order must end fully paid, otherwise the whole transaction rolls back.
 */
export async function recordPosPayments(tx: Db, order: { id: string; totalCents: number }, shiftId: string, inputs: PosPaymentInput[]) {
  let remaining = order.totalCents;
  for (const p of inputs) {
    if (remaining <= 0) throw Errors.badRequest('The order is already fully paid', 'OVERPAYMENT');
    let applied: number;
    let tendered: number | null = null;
    let change: number | null = null;
    if (p.method === 'CASH') {
      tendered = p.tenderedCents ?? p.amountCents;
      applied = Math.min(tendered, remaining);
      change = tendered - applied;
    } else {
      applied = p.amountCents;
      if (applied > remaining) throw Errors.badRequest('Card/wallet payment is more than the amount due', 'OVERPAYMENT');
    }
    if (applied <= 0) throw Errors.badRequest('Payment amount must be greater than zero', 'INVALID_PAYMENT');
    await tx.payment.create({
      data: {
        orderId: order.id,
        shiftId,
        method: p.method,
        status: 'SUCCEEDED',
        amountCents: applied,
        tenderedCents: tendered,
        changeCents: change,
        provider: p.method === 'CASH' ? null : 'terminal',
      },
    });
    remaining -= applied;
  }
  if (remaining > 0) throw Errors.badRequest('Payment does not cover the total', 'UNDERPAID', { remainingCents: remaining });
}

// ───────────── refunds ─────────────
export const refundableCents = (payments: { status: string; amountCents: number; refunds: { amountCents: number }[] }[]) =>
  payments
    .filter((p) => p.status === 'SUCCEEDED' || p.status === 'PARTIALLY_REFUNDED')
    .reduce((a, p) => a + p.amountCents - p.refunds.reduce((x, r) => x + r.amountCents, 0), 0);

/** Spreads a refund over the order's payments, newest first. Never exceeds what was actually paid. */
export async function refundAcrossPayments(tx: Db, orderId: string, amountCents: number, reason: string, staffId: string): Promise<void> {
  const payments = await tx.payment.findMany({
    where: { orderId, status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED'] } },
    include: { refunds: true },
    orderBy: { createdAt: 'desc' },
  });
  let left = amountCents;
  for (const p of payments) {
    if (left <= 0) break;
    const room = p.amountCents - p.refunds.reduce((a, r) => a + r.amountCents, 0);
    if (room <= 0) continue;
    const take = Math.min(room, left);
    await tx.refund.create({ data: { paymentId: p.id, amountCents: take, reason, staffId } });
    await tx.payment.update({ where: { id: p.id }, data: { status: take === room ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
    left -= take;
  }
  if (left > 0) throw Errors.badRequest('Refund is more than the refundable amount', 'REFUND_EXCEEDS');
}

// ───────────── online payments (provider abstraction) ─────────────
// The sandbox provider mimics a tokenising provider such as Stripe: the server only ever sees an opaque
// token ("tok_success" / "tok_declined"), never a card number. Both the sandbox flow and the signed webhook
// funnel into applyPaymentEvent(), so swapping in Stripe means changing only intent creation + the confirm UI.
export async function createSandboxIntent(tx: Db, orderId: string, amountCents: number) {
  return tx.payment.create({
    data: { orderId, method: 'CARD', status: 'PENDING', amountCents, provider: 'sandbox', providerRef: `sbx_pi_${randomToken(16)}` },
  });
}

export const SANDBOX_TOKENS = { tok_success: 'payment.succeeded', tok_declined: 'payment.failed' } as const;

export async function confirmSandboxPayment(providerRef: string, token: string) {
  const type = SANDBOX_TOKENS[token as keyof typeof SANDBOX_TOKENS];
  if (!type) throw Errors.badRequest('Unknown test card token', 'INVALID_TOKEN');
  const payment = await prisma.payment.findUnique({ where: { providerRef } });
  if (!payment || payment.provider !== 'sandbox') throw Errors.notFound('Payment');
  await applyPaymentEvent({ provider: 'sandbox', eventId: `evt_${randomToken(12)}`, type, providerRef });
  const after = await prisma.payment.findUnique({ where: { id: payment.id }, select: { status: true } });
  return { status: after?.status ?? 'FAILED' };
}

export type PaymentEventType = 'payment.succeeded' | 'payment.failed';

/** Idempotent: each (provider, eventId) is processed once, so provider retries are harmless. */
export async function applyPaymentEvent(e: { provider: string; eventId: string; type: PaymentEventType; providerRef: string }) {
  return prisma.$transaction(async (tx) => {
    const fresh = await tx.webhookEvent.createMany({ data: [{ provider: e.provider, eventId: e.eventId, type: e.type }], skipDuplicates: true });
    if (fresh.count === 0) return { duplicate: true };

    const payment = await tx.payment.findUnique({ where: { providerRef: e.providerRef }, include: { order: true } });
    if (payment && payment.status === 'PENDING') {
      if (e.type === 'payment.succeeded') {
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'SUCCEEDED' } });
        if (payment.order.status === 'PENDING_PAYMENT') {
          await tx.order.update({ where: { id: payment.orderId }, data: { status: 'PENDING' } });
        } else if (payment.order.status === 'CANCELLED') {
          // Paid after the reservation expired: keep the money visible so a manager refunds it.
          await recordAudit(tx, { actorType: 'SYSTEM', action: 'payment.late_success', entityType: 'Order', entityId: payment.orderId, metadata: { amountCents: payment.amountCents } });
        }
      } else {
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
        const r = await tx.order.updateMany({ where: { id: payment.orderId, status: 'PENDING_PAYMENT' }, data: { status: 'CANCELLED' } });
        if (r.count === 1) await restockOrder(tx, payment.orderId, 'VOID_RETURN');
      }
    }
    await tx.webhookEvent.updateMany({ where: { provider: e.provider, eventId: e.eventId }, data: { processedAt: new Date() } });
    return { duplicate: false };
  });
}

/** Cancels unpaid online orders whose stock reservation has expired and releases the stock. */
export async function expireStaleOrders(): Promise<number> {
  const cutoff = new Date(Date.now() - env.PENDING_PAYMENT_TTL_MINUTES * 60_000);
  const stale = await prisma.order.findMany({ where: { status: 'PENDING_PAYMENT', createdAt: { lt: cutoff } }, select: { id: true } });
  let n = 0;
  for (const { id } of stale) {
    await prisma.$transaction(async (tx) => {
      const r = await tx.order.updateMany({ where: { id, status: 'PENDING_PAYMENT' }, data: { status: 'CANCELLED' } });
      if (r.count !== 1) return;
      await tx.payment.updateMany({ where: { orderId: id, status: 'PENDING' }, data: { status: 'FAILED' } });
      await restockOrder(tx, id, 'VOID_RETURN');
      n++;
    });
  }
  return n;
}

export { verifyWebhookSignature } from './webhook-signature';
