import { createHmac } from 'node:crypto';
import { safeEqual } from '../../lib/crypto';

/** Stripe-compatible scheme: header `t=<unix>,v1=<hmac-sha256(secret, "<t>.<raw body>")>`; rejects stale timestamps. */
export function verifyWebhookSignature(raw: Buffer, header: string | undefined, secret: string, nowMs = Date.now(), toleranceSec = 300): boolean {
  if (!header) return false;
  let t = NaN;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') t = Number(v);
    if (k === 'v1') v1.push(v);
  }
  if (!Number.isFinite(t) || Math.abs(nowMs / 1000 - t) > toleranceSec) return false; // replay protection
  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex');
  return v1.some((v) => safeEqual(v, expected));
}
