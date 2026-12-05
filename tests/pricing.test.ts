import { describe, expect, it } from 'vitest';
import { priceOrder } from '../src/modules/orders/pricing';

const incl = (unit: number, qty = 1) => ({ unitPriceCents: unit, quantity: qty, taxRateBps: 1200, taxInclusive: true });
const excl = (unit: number, qty = 1) => ({ unitPriceCents: unit, quantity: qty, taxRateBps: 1200, taxInclusive: false });

describe('pricing engine', () => {
  it('tax-inclusive: price already contains tax', () => {
    const r = priceOrder([incl(11200)], undefined);
    expect(r).toMatchObject({ subtotalCents: 10000, taxCents: 1200, totalCents: 11200 });
  });
  it('tax-exclusive: tax is added on top', () => {
    const r = priceOrder([excl(10000)], undefined);
    expect(r).toMatchObject({ subtotalCents: 10000, taxCents: 1200, totalCents: 11200 });
  });
  it('quantity, delivery fee and tip are added server-side', () => {
    const r = priceOrder([incl(5600, 3)], undefined, { deliveryFeeCents: 5000, tipCents: 1000 });
    expect(r.totalCents).toBe(5600 * 3 + 5000 + 1000);
  });
  it('percent discount reduces tax proportionally', () => {
    const r = priceOrder([incl(11200)], { type: 'PERCENT', bps: 1000 });
    expect(r.discountCents).toBe(1120);
    expect(r.totalCents).toBe(10080);
    expect(r.subtotalCents + r.taxCents).toBe(10080);
  });
  it('discount allocation always sums exactly to the discount (no lost cents)', () => {
    const lines = [incl(333), incl(777), incl(1001, 2)];
    for (const cents of [1, 7, 99, 1000, 5000]) {
      const r = priceOrder(lines, { type: 'FIXED', cents });
      expect(r.lines.reduce((a, l) => a + l.discountCents, 0)).toBe(r.discountCents);
      expect(r.totalCents).toBe(r.lines.reduce((a, l) => a + l.totalCents, 0));
    }
  });
  it('discount can never exceed the order value or go negative', () => {
    const r = priceOrder([incl(500)], { type: 'FIXED', cents: 99999 });
    expect(r.discountCents).toBe(500);
    expect(r.totalCents).toBe(0);
  });
  it('line totals always equal subtotal + tax', () => {
    const r = priceOrder([incl(1999, 3), excl(450, 7)], { type: 'PERCENT', bps: 1500 });
    r.lines.forEach((l) => expect(l.subtotalCents + l.taxCents).toBe(l.totalCents));
  });
});
