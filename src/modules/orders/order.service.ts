import { Prisma, type OrderChannel, type OrderStatus, type FulfillmentType } from '@prisma/client';
import { env } from '../../config/env';
import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { priceOrder, type Discount, type PricedOrder } from './pricing';

type Db = Prisma.TransactionClient;

export interface OrderItemInput {
  productId: string;
  quantity: number;
  modifierIds: string[];
  notes?: string;
  unitPriceOverrideCents?: number; // POS only, needs price:override
}

export const orderInclude = {
  items: { include: { modifiers: true }, orderBy: { id: 'asc' } },
  payments: { include: { refunds: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;
export type FullOrder = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

interface BuiltLine {
  productId: string;
  sku: string;
  name: string;
  trackInventory: boolean;
  unitBaseCents: number;
  unitPriceCents: number; // base (or override) + modifier deltas
  quantity: number;
  taxRateBps: number;
  taxInclusive: boolean;
  notes?: string;
  overridden: boolean;
  modifiers: { id: string; name: string; priceDeltaCents: number }[];
}

export interface BuiltCart {
  lines: BuiltLine[];
  priced: PricedOrder;
  unavailable: { productId: string; name: string; available: number }[];
}

/** Loads authoritative prices/tax/modifiers from the DB and prices the cart. Client prices are never trusted. */
export async function buildCart(
  db: Db,
  p: {
    channel: OrderChannel;
    items: OrderItemInput[];
    discount?: Discount;
    deliveryFeeCents?: number;
    tipCents?: number;
    allowOverride: boolean;
  },
): Promise<BuiltCart> {
  if (p.items.length === 0) throw Errors.badRequest('Cart is empty', 'EMPTY_CART');
  const ids = [...new Set(p.items.map((i) => i.productId))];
  const products = await db.product.findMany({
    where: { id: { in: ids }, isActive: true, ...(p.channel === 'ONLINE' ? { isOnlineVisible: true } : {}) },
    include: { taxRule: true, modifierGroups: { include: { group: { include: { modifiers: { where: { isActive: true } } } } } } },
  });
  const byId = new Map(products.map((x) => [x.id, x]));

  const lines: BuiltLine[] = p.items.map((item) => {
    const prod = byId.get(item.productId);
    if (!prod) throw Errors.badRequest('A product in your cart is no longer available', 'PRODUCT_UNAVAILABLE', { productId: item.productId });
    if (new Set(item.modifierIds).size !== item.modifierIds.length) throw Errors.badRequest('Duplicate modifier', 'INVALID_MODIFIERS');

    const chosen: BuiltLine['modifiers'] = [];
    for (const pg of prod.modifierGroups) {
      const picked = pg.group.modifiers.filter((m) => item.modifierIds.includes(m.id));
      if (picked.length < pg.group.minSelect || picked.length > Math.max(pg.group.maxSelect, pg.group.minSelect)) {
        throw Errors.badRequest(`Choose ${pg.group.minSelect}–${pg.group.maxSelect} option(s) for "${pg.group.name}" on ${prod.name}`, 'INVALID_MODIFIERS');
      }
      picked.forEach((m) => chosen.push({ id: m.id, name: m.name, priceDeltaCents: m.priceDeltaCents }));
    }
    if (chosen.length !== item.modifierIds.length) throw Errors.badRequest(`Invalid option selected for ${prod.name}`, 'INVALID_MODIFIERS');

    let base = prod.priceCents;
    let overridden = false;
    if (item.unitPriceOverrideCents !== undefined && item.unitPriceOverrideCents !== prod.priceCents) {
      if (!p.allowOverride) throw Errors.forbidden('PRICE_OVERRIDE_DENIED', 'You are not allowed to override prices');
      base = item.unitPriceOverrideCents;
      overridden = true;
    }
    const delta = chosen.reduce((a, m) => a + m.priceDeltaCents, 0);
    return {
      productId: prod.id,
      sku: prod.sku,
      name: prod.name,
      trackInventory: prod.trackInventory,
      unitBaseCents: base,
      unitPriceCents: base + delta,
      quantity: item.quantity,
      taxRateBps: prod.taxRule.rateBps,
      taxInclusive: prod.taxRule.inclusive,
      notes: item.notes,
      overridden,
      modifiers: chosen,
    };
  });

  if (p.discount && !p.allowOverride) throw Errors.forbidden('DISCOUNT_DENIED', 'You are not allowed to apply discounts');

  const priced = priceOrder(lines, p.discount, { deliveryFeeCents: p.deliveryFeeCents, tipCents: p.tipCents });

  const need = new Map<string, number>();
  lines.forEach((l) => l.trackInventory && need.set(l.productId, (need.get(l.productId) ?? 0) + l.quantity));
  const unavailable = [...need]
    .map(([id, qty]) => ({ product: byId.get(id)!, qty }))
    .filter(({ product, qty }) => product.stockQty < qty)
    .map(({ product }) => ({ productId: product.id, name: product.name, available: product.stockQty }));

  return { lines, priced, unavailable };
}

export interface CreateOrderParams {
  channel: OrderChannel;
  fulfillment: FulfillmentType;
  status: OrderStatus;
  items: OrderItemInput[];
  discount?: Discount;
  deliveryFeeCents?: number;
  tipCents?: number;
  reserveStock: boolean; // false for HELD carts
  allowOverride: boolean;
  scheduledFor?: Date;
  notes?: string;
  customerId?: string;
  guest?: { name: string; email?: string; phone?: string };
  deliveryAddress?: Prisma.InputJsonValue;
  cashierId?: string;
  shiftId?: string;
  trackingTokenHash?: string;
  idempotencyKey?: string;
}

export function validateSchedule(d: Date | undefined): void {
  if (!d) return;
  const now = Date.now();
  if (d.getTime() < now + env.MIN_LEAD_MINUTES * 60_000) {
    throw Errors.badRequest(`Choose a time at least ${env.MIN_LEAD_MINUTES} minutes from now`, 'INVALID_SCHEDULE');
  }
  if (d.getTime() > now + 7 * 24 * 3600_000) throw Errors.badRequest('Orders can be scheduled up to 7 days ahead', 'INVALID_SCHEDULE');
}

/** Creates the order (and reserves stock) inside the caller's transaction. Returns the priced order + audit hints. */
export async function createOrderTx(tx: Db, p: CreateOrderParams) {
  const cart = await buildCart(tx, p);

  const order = await tx.order.create({
    data: {
      channel: p.channel,
      status: p.status,
      fulfillment: p.fulfillment,
      scheduledFor: p.scheduledFor,
      currency: env.CURRENCY,
      subtotalCents: cart.priced.subtotalCents,
      discountCents: cart.priced.discountCents,
      taxCents: cart.priced.taxCents,
      deliveryFeeCents: cart.priced.deliveryFeeCents,
      tipCents: cart.priced.tipCents,
      totalCents: cart.priced.totalCents,
      customerId: p.customerId,
      cashierId: p.cashierId,
      shiftId: p.shiftId,
      guestName: p.guest?.name,
      guestEmail: p.guest?.email,
      guestPhone: p.guest?.phone,
      deliveryAddress: p.deliveryAddress,
      trackingTokenHash: p.trackingTokenHash,
      notes: p.notes,
      idempotencyKey: p.idempotencyKey,
      items: {
        create: cart.lines.map((l, i) => {
          const pl = cart.priced.lines[i]!;
          return {
            productId: l.productId,
            skuSnapshot: l.sku,
            nameSnapshot: l.name,
            unitPriceCents: l.unitPriceCents,
            quantity: l.quantity,
            taxRateBps: l.taxRateBps,
            taxInclusive: l.taxInclusive,
            lineSubtotalCents: pl.subtotalCents,
            lineTaxCents: pl.taxCents,
            lineTotalCents: pl.totalCents,
            notes: l.notes,
            modifiers: { create: l.modifiers.map((m) => ({ modifierId: m.id, nameSnapshot: m.name, priceDeltaCents: m.priceDeltaCents })) },
          };
        }),
      },
    },
    include: orderInclude,
  });

  if (p.reserveStock) {
    const need = new Map<string, { qty: number; name: string }>();
    cart.lines.forEach((l) => {
      if (l.trackInventory) need.set(l.productId, { qty: (need.get(l.productId)?.qty ?? 0) + l.quantity, name: l.name });
    });
    for (const [productId, { qty, name }] of need) {
      // Conditional decrement: the row-level lock + WHERE makes overselling impossible under concurrency.
      const r = await tx.product.updateMany({ where: { id: productId, stockQty: { gte: qty } }, data: { stockQty: { decrement: qty } } });
      if (r.count !== 1) throw Errors.conflict('OUT_OF_STOCK', `Sorry, "${name}" is out of stock`);
      await tx.stockMovement.create({
        data: { productId, delta: -qty, reason: 'SALE', refType: 'ORDER', refId: order.id, staffId: p.cashierId },
      });
    }
  }

  return { order, overrides: cart.lines.filter((l) => l.overridden).map((l) => ({ sku: l.sku, price: l.unitBaseCents })) };
}

/** Runs create-order + follow-up work atomically and makes client retries safe via a unique idempotency key. */
export async function createOrderIdempotent<T extends { order: FullOrder }>(
  params: CreateOrderParams,
  after: (tx: Db, created: Awaited<ReturnType<typeof createOrderTx>>) => Promise<T>,
): Promise<T & { replayed: boolean }> {
  const key = params.idempotencyKey;
  const existing = async () => (key ? prisma.order.findUnique({ where: { idempotencyKey: key }, include: orderInclude }) : null);

  const prior = await existing();
  if (prior) return { order: prior, replayed: true } as unknown as T & { replayed: boolean };
  try {
    const result = await prisma.$transaction(async (tx) => after(tx, await createOrderTx(tx, params)), { timeout: 15_000 });
    return { ...result, replayed: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && key) {
      const raced = await existing();
      if (raced) return { order: raced, replayed: true } as unknown as T & { replayed: boolean };
    }
    throw e;
  }
}

/** Returns reserved stock to inventory (cancel / failed payment / expiry). Call inside a transaction. */
export async function restockOrder(tx: Db, orderId: string, reason: 'VOID_RETURN' | 'REFUND_RETURN', staffId?: string): Promise<void> {
  const items = await tx.orderItem.findMany({ where: { orderId }, include: { product: { select: { trackInventory: true } } } });
  const qty = new Map<string, number>();
  items.forEach((i) => i.product.trackInventory && qty.set(i.productId, (qty.get(i.productId) ?? 0) + i.quantity));
  for (const [productId, q] of qty) {
    await tx.product.update({ where: { id: productId }, data: { stockQty: { increment: q } } });
    await tx.stockMovement.create({ data: { productId, delta: q, reason, refType: 'ORDER', refId: orderId, staffId } });
  }
}
