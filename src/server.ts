import { env } from './config/env';
import { prisma } from './lib/prisma';
import { redis } from './lib/redis';
import { buildApp } from './app';
import { expireStaleOrders } from './modules/payments/payments.service';

async function main() {
  const app = await buildApp();

  // Releases stock held by abandoned online checkouts. Safe to run on every instance (guarded updates).
  const sweep = setInterval(() => {
    expireStaleOrders()
      .then((n) => n > 0 && app.log.info({ expired: n }, 'expired unpaid online orders'))
      .catch((err) => app.log.error({ err }, 'order expiry sweep failed'));
  }, 60_000);
  sweep.unref();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    clearInterval(sweep);
    try {
      await app.close();
      await prisma.$disconnect();
      await redis.quit();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: env.PORT, host: env.HOST });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
