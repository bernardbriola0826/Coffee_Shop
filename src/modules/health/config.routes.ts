import type { FastifyPluginAsync } from 'fastify';
import { env } from '../../config/env';

export const publicConfigRoutes: FastifyPluginAsync = async (app) => {
  app.get('/config', async () => ({
    data: { storeName: env.STORE_NAME, currency: env.CURRENCY, locale: env.CURRENCY_LOCALE, minLeadMinutes: env.MIN_LEAD_MINUTES, deliveryFeeCents: env.DELIVERY_FEE_CENTS },
  }));
};
