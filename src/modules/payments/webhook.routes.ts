import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env';
import { Errors } from '../../lib/errors';
import { applyPaymentEvent } from './payments.service';
import { verifyWebhookSignature } from './webhook-signature';

const eventSchema = z.object({ id: z.string().min(3).max(100), type: z.enum(['payment.succeeded', 'payment.failed']), data: z.object({ providerRef: z.string().min(8).max(100) }) });

/** Needs the RAW body to verify the HMAC, so it lives in its own encapsulated plugin with a buffer parser. */
export const webhookRoutes: FastifyPluginAsync = async (app) => {
  app.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, body));

  app.post('/', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const raw = req.body as Buffer;
    const sig = (req.headers['stripe-signature'] ?? req.headers['x-signature']) as string | undefined;
    if (!verifyWebhookSignature(raw, sig, env.PAYMENT_WEBHOOK_SECRET)) throw Errors.badRequest('Invalid signature', 'INVALID_SIGNATURE');
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw Errors.badRequest('Malformed JSON', 'BAD_JSON');
    }
    const ev = eventSchema.parse(json);
    await applyPaymentEvent({ provider: 'sandbox', eventId: ev.id, type: ev.type, providerRef: ev.data.providerRef });
    return { received: true };
  });
};
