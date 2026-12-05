import { z } from 'zod';

export const itemSchema = z
  .object({
    productId: z.string().uuid(),
    quantity: z.number().int().min(1).max(999),
    modifierIds: z.array(z.string().uuid()).max(30).default([]),
    notes: z.string().trim().max(200).optional(),
    unitPriceOverrideCents: z.number().int().min(0).max(10_000_000).optional(),
  })
  .strict();

// Storefront carts can never carry a price override.
export const publicItemSchema = itemSchema.omit({ unitPriceOverrideCents: true });

export const discountSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('FIXED'), cents: z.number().int().min(1).max(100_000_000) }).strict(),
  z.object({ type: z.literal('PERCENT'), bps: z.number().int().min(1).max(10_000) }).strict(),
]);

export const moneySchema = z.number().int().min(0).max(100_000_000);
