import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { requirePermission, requireStaff } from '../auth/guards';

const query = z.object({ from: z.coerce.date(), to: z.coerce.date() }).refine((q) => q.to > q.from && q.to.getTime() - q.from.getTime() <= 400 * 86400_000, { message: 'Invalid range' });
const COUNTED = ['PENDING', 'PREPARING', 'READY', 'COMPLETED'] as const; // paid/active orders only

export const reportRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireStaff);
  app.addHook('preHandler', requirePermission('report:view'));

  app.get('/summary', async (req) => {
    const { from, to } = query.parse(req.query);
    const range = { gte: from, lt: to };
    const orderWhere = { createdAt: range, status: { in: [...COUNTED] } };

    const [totals, byChannel, byMethod, refunds, topItems, cancelled, daily, lowStock] = await Promise.all([
      prisma.order.aggregate({ where: orderWhere, _sum: { totalCents: true, taxCents: true, discountCents: true, tipCents: true }, _count: true }),
      prisma.order.groupBy({ by: ['channel'], where: orderWhere, _sum: { totalCents: true }, _count: true }),
      prisma.payment.groupBy({ by: ['method'], where: { createdAt: range, status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amountCents: true }, _count: true }),
      prisma.refund.aggregate({ where: { createdAt: range }, _sum: { amountCents: true }, _count: true }),
      prisma.orderItem.groupBy({
        by: ['productId', 'nameSnapshot'], where: { order: orderWhere }, _sum: { quantity: true, lineTotalCents: true },
        orderBy: { _sum: { lineTotalCents: 'desc' } }, take: 10,
      }),
      prisma.order.count({ where: { createdAt: range, status: 'CANCELLED' } }),
      prisma.$queryRaw<{ day: string; orders: number; revenue: number }[]>`
        SELECT to_char(date_trunc('day', (o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${env.REPORT_TIMEZONE}::text), 'YYYY-MM-DD') AS day,
               COUNT(*)::int AS orders, COALESCE(SUM(o."totalCents"), 0)::int AS revenue
        FROM orders o
        WHERE o."createdAt" >= ${from} AND o."createdAt" < ${to} AND o.status::text IN ('PENDING','PREPARING','READY','COMPLETED')
        GROUP BY 1 ORDER BY 1`,
      prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM products WHERE "trackInventory" AND "isActive" AND "stockQty" <= "lowStockThreshold"`,
    ]);

    const revenue = totals._sum.totalCents ?? 0;
    const orders = totals._count;
    const refunded = refunds._sum.amountCents ?? 0;
    return {
      data: {
        grossRevenueCents: revenue,
        refundedCents: refunded,
        netRevenueCents: revenue - refunded,
        orders,
        averageOrderCents: orders ? Math.round(revenue / orders) : 0,
        taxCents: totals._sum.taxCents ?? 0,
        discountCents: totals._sum.discountCents ?? 0,
        tipCents: totals._sum.tipCents ?? 0,
        cancelledOrders: cancelled,
        lowStockProducts: lowStock[0]?.n ?? 0,
        byChannel: byChannel.map((c) => ({ channel: c.channel, orders: c._count, revenueCents: c._sum.totalCents ?? 0 })),
        paymentBreakdown: byMethod.map((m) => ({ method: m.method, payments: m._count, amountCents: m._sum.amountCents ?? 0 })),
        topItems: topItems.map((t) => ({ name: t.nameSnapshot, quantity: t._sum.quantity ?? 0, revenueCents: t._sum.lineTotalCents ?? 0 })),
        daily,
      },
    };
  });
};
