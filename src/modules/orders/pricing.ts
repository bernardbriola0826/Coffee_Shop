/**
 * Pure, deterministic money maths. Integer minor units only; no floats are ever stored.
 * Both the quote endpoint and order creation call this, so what the customer sees is what is charged.
 *
 * Per line:  gross = unit * qty;   net = gross - allocated discount
 *   tax-inclusive: tax = round(net * r / (10000 + r)),  subtotal = net - tax,  total = net
 *   tax-exclusive: tax = round(net * r / 10000),        subtotal = net,        total = net + tax
 * Order:     total = sum(line totals) + delivery fee + tip
 */
export interface PricingLineInput {
  unitPriceCents: number; // base + modifier deltas
  quantity: number;
  taxRateBps: number;
  taxInclusive: boolean;
}

export type Discount = { type: 'FIXED'; cents: number } | { type: 'PERCENT'; bps: number };

export interface PricedLine {
  grossCents: number;
  discountCents: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  subtotalCents: number; // net of tax, after discount
  discountCents: number;
  taxCents: number;
  deliveryFeeCents: number;
  tipCents: number;
  totalCents: number;
}

const divRound = (num: number, den: number): number => Math.floor((num * 2 + den) / (den * 2));

export function priceOrder(
  lines: PricingLineInput[],
  discount: Discount | undefined,
  extras: { deliveryFeeCents?: number; tipCents?: number } = {},
): PricedOrder {
  const grosses = lines.map((l) => l.unitPriceCents * l.quantity);
  const grossTotal = grosses.reduce((a, b) => a + b, 0);

  let discountTotal = 0;
  if (discount && grossTotal > 0) {
    discountTotal =
      discount.type === 'FIXED' ? Math.min(discount.cents, grossTotal) : divRound(grossTotal * Math.min(discount.bps, 10000), 10000);
  }

  // Allocate the discount proportionally (BigInt avoids precision loss); leftover cents go to the first lines.
  const alloc = grosses.map((g) => (grossTotal > 0 ? Number((BigInt(discountTotal) * BigInt(g)) / BigInt(grossTotal)) : 0));
  let leftover = discountTotal - alloc.reduce((a, b) => a + b, 0);
  for (let i = 0; leftover > 0 && i < alloc.length; i = (i + 1) % alloc.length) {
    const room = (grosses[i] ?? 0) - (alloc[i] ?? 0);
    if (room > 0) {
      alloc[i] = (alloc[i] ?? 0) + 1;
      leftover--;
    }
    if (alloc.every((a, j) => a >= (grosses[j] ?? 0))) break;
  }

  const priced: PricedLine[] = lines.map((l, i) => {
    const gross = grosses[i] ?? 0;
    const disc = alloc[i] ?? 0;
    const net = gross - disc;
    if (l.taxInclusive) {
      const tax = divRound(net * l.taxRateBps, 10000 + l.taxRateBps);
      return { grossCents: gross, discountCents: disc, subtotalCents: net - tax, taxCents: tax, totalCents: net };
    }
    const tax = divRound(net * l.taxRateBps, 10000);
    return { grossCents: gross, discountCents: disc, subtotalCents: net, taxCents: tax, totalCents: net + tax };
  });

  const sum = (f: (p: PricedLine) => number) => priced.reduce((a, p) => a + f(p), 0);
  const deliveryFeeCents = extras.deliveryFeeCents ?? 0;
  const tipCents = extras.tipCents ?? 0;
  return {
    lines: priced,
    subtotalCents: sum((p) => p.subtotalCents),
    discountCents: discountTotal,
    taxCents: sum((p) => p.taxCents),
    deliveryFeeCents,
    tipCents,
    totalCents: sum((p) => p.totalCents) + deliveryFeeCents + tipCents,
  };
}
