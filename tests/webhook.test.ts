import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhookSignature } from '../src/modules/payments/webhook-signature';

const secret = 'whsec_test_0123456789abcdef';
const body = Buffer.from('{"id":"evt_1","type":"payment.succeeded"}');
const sign = (t: number, b: Buffer = body, s = secret) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.`).update(b).digest('hex')}`;

describe('webhook signature verification', () => {
  const now = 1_800_000_000_000;
  const t = now / 1000;
  it('accepts a correct, fresh signature', () => expect(verifyWebhookSignature(body, sign(t), secret, now)).toBe(true));
  it('rejects a tampered body', () => expect(verifyWebhookSignature(Buffer.from('{"id":"evt_1","type":"x"}'), sign(t), secret, now)).toBe(false));
  it('rejects the wrong secret', () => expect(verifyWebhookSignature(body, sign(t, body, 'other-secret-0123456789'), secret, now)).toBe(false));
  it('rejects stale timestamps (replay)', () => expect(verifyWebhookSignature(body, sign(t - 3600), secret, now)).toBe(false));
  it('rejects missing or malformed headers', () => {
    expect(verifyWebhookSignature(body, undefined, secret, now)).toBe(false);
    expect(verifyWebhookSignature(body, 'garbage', secret, now)).toBe(false);
  });
});
