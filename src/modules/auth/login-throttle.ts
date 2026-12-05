import { env } from '../../config/env';
import { redis } from '../../lib/redis';
import { sha256Hex } from '../../lib/crypto';
import { Errors } from '../../lib/errors';

/**
 * Brute-force lockout keyed by the submitted identifier (hashed). It counts failures for
 * non-existent accounts too, so lockout behaviour cannot be used to enumerate users.
 * Per-IP limiting is handled separately by the rate-limit plugin.
 */
export class LoginThrottle {
  constructor(private readonly scope: 'staff' | 'customer') {}
  private key = (id: string) => `lock:${this.scope}:${sha256Hex(id)}`;

  async assertAllowed(id: string): Promise<void> {
    const k = this.key(id);
    const attempts = Number((await redis.get(k)) ?? 0);
    if (attempts >= env.LOGIN_MAX_ATTEMPTS) throw Errors.tooMany(Math.max(await redis.ttl(k), 1));
  }

  async recordFailure(id: string): Promise<void> {
    const k = this.key(id);
    await redis.multi().incr(k).expire(k, env.LOGIN_LOCKOUT_SECONDS).exec();
  }

  async reset(id: string): Promise<void> {
    await redis.del(this.key(id));
  }
}
