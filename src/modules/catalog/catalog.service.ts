import { prisma } from '../../lib/prisma';

/** Public/POS catalogue. The storefront never receives exact stock counts or SKU/barcode internals. */
export async function getCatalog(opts: { online: boolean }) {
  const [categories, products] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.product.findMany({
      where: { isActive: true, ...(opts.online ? { isOnlineVisible: true } : {}) },
      orderBy: { name: 'asc' },
      include: { taxRule: { select: { rateBps: true, inclusive: true } }, modifierGroups: { orderBy: { sortOrder: 'asc' }, include: { group: { include: { modifiers: { where: { isActive: true }, orderBy: { name: 'asc' } } } } } } },
    }),
  ]);
  return {
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      categoryId: p.categoryId,
      priceCents: p.priceCents,
      available: !p.trackInventory || p.stockQty > 0,
      lowStock: p.trackInventory && p.stockQty > 0 && p.stockQty <= p.lowStockThreshold,
      ...(opts.online ? {} : { sku: p.sku, barcode: p.barcode, stockQty: p.trackInventory ? p.stockQty : null }),
      modifierGroups: p.modifierGroups.map((pg) => ({
        id: pg.group.id,
        name: pg.group.name,
        minSelect: pg.group.minSelect,
        maxSelect: pg.group.maxSelect,
        modifiers: pg.group.modifiers.map((m) => ({ id: m.id, name: m.name, priceDeltaCents: m.priceDeltaCents })),
      })),
    })),
  };
}
