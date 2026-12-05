import Fastify, { type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { env } from './config/env';
import { auditRoutes } from './modules/audit/audit.routes';
import { staffAuthRoutes } from './modules/auth/staff-auth.routes';
import { catalogAdminRoutes } from './modules/catalog/catalog.routes';
import { customerAuthRoutes } from './modules/customer/customer-auth.routes';
import { publicConfigRoutes } from './modules/health/config.routes';
import { healthRoutes } from './modules/health/health.routes';
import { orderAdminRoutes } from './modules/orders/order-admin.routes';
import { webhookRoutes } from './modules/payments/webhook.routes';
import { posRoutes } from './modules/pos/pos.routes';
import { reportRoutes } from './modules/reports/reports.routes';
import { staffAdminRoutes } from './modules/staff/staff-admin.routes';
import { storefrontRoutes } from './modules/storefront/storefront.routes';
import { uiRoutes } from './modules/ui/ui.routes';
import { registerErrorHandling } from './plugins/error-handler';
import { registerSecurity } from './plugins/security';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: env.TRUST_PROXY, // env.ts also forces this on for Render
    bodyLimit: 100 * 1024,
    genReqId: () => randomUUID(),
    logger: {
      level: env.LOG_LEVEL,
      redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'req.headers["stripe-signature"]', 'res.headers["set-cookie"]', '*.password', '*.passwordHash', '*.pin', '*.token', '*.trackingToken', '*.csrfToken'],
        censor: '[REDACTED]',
      },
      serializers: { req: (req) => ({ method: req.method, url: req.url.split('?')[0], id: req.id }) },
    },
  });

  await registerSecurity(app);
  registerErrorHandling(app);

  await app.register(healthRoutes);
  await app.register(uiRoutes); // /, /admin, /pos, /assets/*

  await app.register(publicConfigRoutes, { prefix: '/api/public' });

  // Staff principal
  await app.register(staffAuthRoutes, { prefix: '/api/staff/auth' });
  await app.register(posRoutes, { prefix: '/api/pos' });
  await app.register(staffAdminRoutes, { prefix: '/api/admin/staff' });
  await app.register(catalogAdminRoutes, { prefix: '/api/admin' });
  await app.register(orderAdminRoutes, { prefix: '/api/admin/orders' });
  await app.register(reportRoutes, { prefix: '/api/admin/reports' });
  await app.register(auditRoutes, { prefix: '/api/admin/audit' });

  // Customer principal
  await app.register(customerAuthRoutes, { prefix: '/api/storefront/auth' });
  await app.register(storefrontRoutes, { prefix: '/api/storefront' });

  // Provider callbacks (signature-verified, no cookies)
  await app.register(webhookRoutes, { prefix: '/api/webhooks/payments' });

  return app;
}
