import type { FastifyPluginAsync } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { recordAudit } from '../audit/audit.service';
import { requirePermission, requireStaff } from '../auth/guards';

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const nullableText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);

const productBody = z
  .object({
    sku: z.string().trim().min(1).max(64),
    barcode: nullableText(64),
    name: z.string().trim().min(1).max(120),
    description: nullableText(1000),
    categoryId: uuid,
    taxRuleId: uuid,
    priceCents: z.number().int().min(0).max(10_000_000),
    trackInventory: z.boolean().default(true),
    stockQty: z.number().int().min(0).max(1_000_000).default(0),
    lowStockThreshold: z.number().int().min(0).max(1_000_000).default(5),
    isActive: z.boolean().default(true),
    isOnlineVisible: z.boolean().default(true),
    modifierGroupIds: z.array(uuid).max(20).default([]),
  })
  .strict();

const lowStockIds = async (): Promise<string[]> =>
  (
    await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM products WHERE "trackInventory" AND "isActive" AND "stockQty" <= "lowStockThreshold"`
  ).map((r) => r.id);

export const catalogAdminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireStaff);
  const read = requirePermission('product:read');

  // ── categories
  app.get('/categories', { preHandler: [read] }, async () => ({
    data: await prisma.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { products: true } } } }),
  }));
  const categoryBody = z.object({ name: z.string().trim().min(1).max(80), sortOrder: z.number().int().min(0).max(9999).default(0), isActive: z.boolean().default(true) }).strict();
  app.post('/categories', { preHandler: [requirePermission('category:write')] }, async (req, reply) =>
    reply.code(201).send({ data: await prisma.category.create({ data: categoryBody.parse(req.body) }) }),
  );
  app.patch('/categories/:id', { preHandler: [requirePermission('category:write')] }, async (req) => {
    const { id } = idParam.parse(req.params);
    return { data: await prisma.category.update({ where: { id }, data: categoryBody.partial().parse(req.body) }) };
  });

  // ── tax rules (changes affect every future price, so they are audited)
  app.get('/tax-rules', { preHandler: [read] }, async () => ({ data: await prisma.taxRule.findMany({ orderBy: { name: 'asc' } }) }));
  const taxBody = z.object({ name: z.string().trim().min(1).max(60), rateBps: z.number().int().min(0).max(10_000), inclusive: z.boolean().default(true), isActive: z.boolean().default(true) }).strict();
  app.post('/tax-rules', { preHandler: [requirePermission('tax:write')] }, async (req, reply) => {
    const body = taxBody.parse(req.body);
    const rule = await prisma.$transaction(async (tx) => {
      const r = await tx.taxRule.create({ data: body });
      await recordAudit(tx, { actorType: 'STAFF', actorId: req.staff!.id, action: 'tax.create', entityType: 'TaxRule', entityId: r.id, metadata: body, ip: req.ip });
      return r;
    });
    return reply.code(201).send({ data: rule });
  });
  app.patch('/tax-rules/:id', { preHandler: [requirePermission('tax:write')] }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = taxBody.partial().parse(req.body);
    return {
      data: await prisma.$transaction(async (tx) => {
        const before = await tx.taxRule.findUnique({ where: { id } });
        if (!before) throw Errors.notFound('Tax rule');
        const r = await tx.taxRule.update({ where: { id }, data: body });
        await recordAudit(tx, { actorType: 'STAFF', actorId: req.staff!.id, action: 'tax.update', entityType: 'TaxRule', entityId: id, metadata: { from: { rateBps: before.rateBps, inclusive: before.inclusive }, to: body }, ip: req.ip });
        return r;
      }),
    };
  });

  // ── modifier groups
  const modifierSchema = z.object({ id: uuid.optional(), name: z.string().trim().min(1).max(80), priceDeltaCents: z.number().int().min(-1_000_000).max(1_000_000).default(0), isActive: z.boolean().default(true) }).strict();
  const groupBody = z
    .object({ name: z.string().trim().min(1).max(80), minSelect: z.number().int().min(0).max(20).default(0), maxSelect: z.number().int().min(1).max(20).default(1), modifiers: z.array(modifierSchema).max(50) })
    .strict()
    .refine((g) => g.minSelect <= g.maxSelect, { message: 'minSelect must be ≤ maxSelect' });

  app.get('/modifier-groups', { preHandler: [read] }, async () => ({
    data: await prisma.modifierGroup.findMany({ orderBy: { name: 'asc' }, include: { modifiers: { orderBy: { name: 'asc' } } } }),
  }));
  app.post('/modifier-groups', { preHandler: [requirePermission('product:write')] }, async (req, reply) => {
    const { modifiers, ...g } = groupBody.parse(req.body);
    const created = await prisma.modifierGroup.create({
      data: { ...g, modifiers: { create: modifiers.map(({ id: _i, ...m }) => m) } },
      include: { modifiers: true },
    });
    return reply.code(201).send({ data: created });
  });
  app.put('/modifier-groups/:id', { preHandler: [requirePermission('product:write')] }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { modifiers, ...g } = groupBody.parse(req.body);
    await prisma.$transaction(async (tx) => {
      await tx.modifierGroup.update({ where: { id }, data: g });
      const keep = modifiers.filter((m) => m.id).map((m) => m.id!);
      // Removed modifiers are deactivated, not deleted, so historical orders stay intact.
      await tx.modifier.updateMany({ where: { groupId: id, id: { notIn: keep } }, data: { isActive: false } });
      for (const m of modifiers) {
        const { id: mid, ...data } = m;
        if (mid) await tx.modifier.updateMany({ where: { id: mid, groupId: id }, data });
        else await tx.modifier.create({ data: { ...data, groupId: id } });
      }
    });
    return { data: await prisma.modifierGroup.findUnique({ where: { id }, include: { modifiers: { orderBy: { name: 'asc' } } } }) };
  });

  // ── products
  const listQuery = z.object({ q: z.string().trim().max(80).optional(), categoryId: uuid.optional(), lowStock: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) });
  app.get('/products', { preHandler: [read] }, async (req) => {
    const q = listQuery.parse(req.query);
    const where: Prisma.ProductWhereInput = {
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.lowStock === 'true' ? { id: { in: await lowStockIds() } } : {}),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }, { barcode: q.q }] } : {}),
    };
    const rows = await prisma.product.findMany({ where, orderBy: { name: 'asc' }, take: q.limit, include: { category: { select: { name: true } }, taxRule: { select: { name: true } }, modifierGroups: { select: { groupId: true } } } });
    return { data: rows.map(({ modifierGroups, ...p }) => ({ ...p, modifierGroupIds: modifierGroups.map((g) => g.groupId) })) };
  });

  app.post('/products', { preHandler: [requirePermission('product:write')] }, async (req, reply) => {
    const { modifierGroupIds, ...data } = productBody.parse(req.body);
    const product = await prisma.$transaction(async (tx) => {
      const p = await tx.product.create({ data: { ...data, modifierGroups: { create: modifierGroupIds.map((groupId, i) => ({ groupId, sortOrder: i })) } } });
      if (data.stockQty > 0) await tx.stockMovement.create({ data: { productId: p.id, delta: data.stockQty, reason: 'RESTOCK', refType: 'INITIAL', staffId: req.staff!.id } });
      await recordAudit(tx, { actorType: 'STAFF', actorId: req.staff!.id, action: 'product.create', entityType: 'Product', entityId: p.id, metadata: { sku: p.sku, priceCents: p.priceCents }, ip: req.ip });
      return p;
    });
    return reply.code(201).send({ data: product });
  });

  app.patch('/products/:id', { preHandler: [requirePermission('product:write')] }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { modifierGroupIds, ...data } = productBody.omit({ stockQty: true }).partial().parse(req.body);
    return {
      data: await prisma.$transaction(async (tx) => {
        const before = await tx.product.findUnique({ where: { id } });
        if (!before) throw Errors.notFound('Product');
        const p = await tx.product.update({ where: { id }, data });
        if (modifierGroupIds) {
          await tx.productModifierGroup.deleteMany({ where: { productId: id } });
          await tx.productModifierGroup.createMany({ data: modifierGroupIds.map((groupId, i) => ({ productId: id, groupId, sortOrder: i })) });
        }
        if (data.priceCents !== undefined && data.priceCents !== before.priceCents) {
          await recordAudit(tx, { actorType: 'STAFF', actorId: req.staff!.id, action: 'product.price_change', entityType: 'Product', entityId: id, metadata: { sku: before.sku, fromCents: before.priceCents, toCents: data.priceCents }, ip: req.ip });
        }
        return p;
      }),
    };
  });

  // ── inventory
  const stockBody = z
    .object({ delta: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, 'delta cannot be zero'), reason: z.enum(['RESTOCK', 'ADJUSTMENT', 'WASTE']), note: z.string().trim().max(200).optional() })
    .strict()
    .refine((b) => (b.reason === 'RESTOCK' ? b.delta > 0 : b.reason === 'WASTE' ? b.delta < 0 : true), { message: 'RESTOCK must add stock and WASTE must remove it' });

  app.post('/products/:id/stock', { preHandler: [requirePermission('inventory:adjust')] }, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = stockBody.parse(req.body);
    return {
      data: await prisma.$transaction(async (tx) => {
        const r = await tx.product.updateMany({ where: { id, stockQty: { gte: b.delta < 0 ? -b.delta : 0 } }, data: { stockQty: { increment: b.delta } } });
        if (r.count !== 1) throw Errors.conflict('NEGATIVE_STOCK', 'Stock cannot go below zero (or the product does not exist)');
        await tx.stockMovement.create({ data: { productId: id, delta: b.delta, reason: b.reason, refType: 'MANUAL', refId: b.note, staffId: req.staff!.id } });
        await recordAudit(tx, { actorType: 'STAFF', actorId: req.staff!.id, action: 'inventory.adjust', entityType: 'Product', entityId: id, metadata: { delta: b.delta, reason: b.reason, note: b.note }, ip: req.ip });
        return tx.product.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, stockQty: true, lowStockThreshold: true } });
      }),
    };
  });

  app.get('/products/:id/movements', { preHandler: [read] }, async (req) => {
    const { id } = idParam.parse(req.params);
    return { data: await prisma.stockMovement.findMany({ where: { productId: id }, orderBy: { createdAt: 'desc' }, take: 50, include: { staff: { select: { name: true } } } }) };
  });

  app.get('/inventory/low', { preHandler: [read] }, async () => ({
    data: await prisma.$queryRaw<{ id: string; name: string; sku: string; stockQty: number; lowStockThreshold: number }[]>`
      SELECT id, name, sku, "stockQty", "lowStockThreshold" FROM products
      WHERE "trackInventory" AND "isActive" AND "stockQty" <= "lowStockThreshold" ORDER BY "stockQty" ASC LIMIT 100`,
  }));
};
