import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';

const prisma = new PrismaClient();
const hash = (s: string) => argon2.hash(s, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });

async function main() {
  const email = process.env.SEED_ADMIN_EMAIL;
  const password = process.env.SEED_ADMIN_PASSWORD;
  const haveCreds = !!email && !!password && password.length >= 12;
  if (!haveCreds && (await prisma.staffUser.count()) === 0) throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (>= 12 chars) to create the first admin');
  // Idempotent: never overwrites an existing account, so it is safe to run on every deploy.
  if (haveCreds) await prisma.staffUser.upsert({ where: { email: email!.toLowerCase() }, update: {}, create: { email: email!.toLowerCase(), name: 'Owner', role: 'SUPER_ADMIN', passwordHash: await hash(password!) } });
  const tax = await prisma.taxRule.upsert({ where: { name: 'VAT 12%' }, update: {}, create: { name: 'VAT 12%', rateBps: 1200, inclusive: true } });
  const general = await prisma.category.upsert({ where: { name: 'General' }, update: {}, create: { name: 'General' } });
  await prisma.register.upsert({ where: { name: 'Front Counter' }, update: {}, create: { name: 'Front Counter' } });
  console.log('Seeded SuperAdmin, tax rule, category and register.');

  // Optional sample data for trying the system out. NEVER enable in production: it creates known credentials.
  if (process.env.SEED_DEMO_DATA !== 'true') return;

  const coffee = await prisma.category.upsert({ where: { name: 'Coffee' }, update: {}, create: { name: 'Coffee', sortOrder: 1 } });
  const bakery = await prisma.category.upsert({ where: { name: 'Bakery' }, update: {}, create: { name: 'Bakery', sortOrder: 2 } });
  let size = await prisma.modifierGroup.findFirst({ where: { name: 'Size' } });
  size ??= await prisma.modifierGroup.create({ data: { name: 'Size', minSelect: 1, maxSelect: 1, modifiers: { create: [{ name: 'Regular', priceDeltaCents: 0 }, { name: 'Large', priceDeltaCents: 2000 }] } } });
  let extras = await prisma.modifierGroup.findFirst({ where: { name: 'Extras' } });
  extras ??= await prisma.modifierGroup.create({ data: { name: 'Extras', minSelect: 0, maxSelect: 2, modifiers: { create: [{ name: 'Extra shot', priceDeltaCents: 3000 }, { name: 'Oat milk', priceDeltaCents: 2500 }] } } });

  const items = [
    { sku: 'LATTE', barcode: '4800000000011', name: 'Ember Latte', description: 'Velvety espresso folded into silky steamed milk.', priceCents: 14000, categoryId: coffee.id, stockQty: 50, groups: [size.id, extras.id] },
    { sku: 'AMERICANO', barcode: '4800000000028', name: 'Midnight Bloom Americano', description: 'Bold espresso softened with fresh hot water.', priceCents: 11000, categoryId: coffee.id, stockQty: 50, groups: [size.id, extras.id] },
    { sku: 'CROISSANT', barcode: '4800000000035', name: 'Honeycloud Croissant', description: 'Golden, flaky layers with a buttery finish.', priceCents: 9500, categoryId: bakery.id, stockQty: 12, groups: [] },
    { sku: 'MUFFIN', barcode: '4800000000042', name: 'Blueberry Orbit Muffin', description: 'A tender muffin bursting with juicy blueberries.', priceCents: 8500, categoryId: bakery.id, stockQty: 4, groups: [] },
  ];
  for (const i of items) {
    const { groups, ...data } = i;
    const p = await prisma.product.upsert({ where: { sku: i.sku }, update: {}, create: { ...data, taxRuleId: tax.id, lowStockThreshold: 5 } });
    for (const [n, groupId] of groups.entries()) await prisma.productModifierGroup.upsert({ where: { productId_groupId: { productId: p.id, groupId } }, update: {}, create: { productId: p.id, groupId, sortOrder: n } });
  }
  void general;

  await prisma.staffUser.upsert({ where: { email: 'cashier@example.com' }, update: {}, create: { email: 'cashier@example.com', name: 'Demo Cashier', role: 'CASHIER', passwordHash: await hash('cashier-demo-pass-1'), pinHash: await hash('1234') } });
  await prisma.staffUser.upsert({ where: { email: 'kitchen@example.com' }, update: {}, create: { email: 'kitchen@example.com', name: 'Demo Kitchen', role: 'KITCHEN_STAFF', passwordHash: await hash('kitchen-demo-pass-1'), pinHash: await hash('5678') } });
  await prisma.staffUser.upsert({ where: { email: 'manager@example.com' }, update: {}, create: { email: 'manager@example.com', name: 'Demo Manager', role: 'MANAGER', passwordHash: await hash('manager-demo-pass-1') } });
  console.log('Demo data added. Demo logins: cashier@/kitchen@/manager@example.com (passwords in prisma/seed.ts), PINs 1234 / 5678.');
}

main().finally(() => prisma.$disconnect());
