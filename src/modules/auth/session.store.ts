import { redis } from '../../lib/redis';
import { randomToken, sha256Hex } from '../../lib/crypto';

export type SessionKind = 'staff' | 'customer';

export interface SessionData {
  kind: SessionKind;
  subjectId: string;
  csrf: string;
  createdAt: number;
  ip?: string;
  ua?: string;
}

/**
 * Opaque, server-side sessions. The browser holds a random 256-bit token; Redis holds only its
 * SHA-256, so a Redis leak cannot be replayed. Each kind (staff/customer) has its own key
 * namespace AND the stored record carries its kind, so one principal's token can never resolve
 * as the other's.
 */
export class SessionStore {
  constructor(
    private readonly kind: SessionKind,
    private readonly idleTtl: number,
    private readonly absoluteTtl: number,
  ) {}

  private key = (hash: string) => `sess:${this.kind}:${hash}`;
  private userKey = (subjectId: string) => `usess:${this.kind}:${subjectId}`;

  /** Always mints a fresh token (prevents session fixation). */
  async create(subjectId: string, meta: { ip?: string; ua?: string }) {
    const token = randomToken(32);
    const hash = sha256Hex(token);
    const data: SessionData = { kind: this.kind, subjectId, csrf: randomToken(24), createdAt: Date.now(), ...meta };
    await redis
      .multi()
      .set(this.key(hash), JSON.stringify(data), 'EX', this.idleTtl)
      .sadd(this.userKey(subjectId), hash)
      .expire(this.userKey(subjectId), this.absoluteTtl)
      .exec();
    return { token, data };
  }

  /** Validates, enforces absolute lifetime, and slides the idle timeout. */
  async get(token: string): Promise<SessionData | null> {
    const hash = sha256Hex(token);
    const raw = await redis.get(this.key(hash));
    if (!raw) return null;

    let data: SessionData;
    try {
      data = JSON.parse(raw) as SessionData;
    } catch {
      return null;
    }
    if (data.kind !== this.kind) return null;

    const ageSeconds = (Date.now() - data.createdAt) / 1000;
    if (ageSeconds > this.absoluteTtl) {
      await this.destroy(token);
      return null;
    }
    await redis.expire(this.key(hash), Math.max(1, Math.min(this.idleTtl, Math.ceil(this.absoluteTtl - ageSeconds))));
    return data;
  }

  async destroy(token: string): Promise<void> {
    const hash = sha256Hex(token);
    const raw = await redis.get(this.key(hash));
    const m = redis.multi().del(this.key(hash));
    if (raw) {
      try {
        m.srem(this.userKey((JSON.parse(raw) as SessionData).subjectId), hash);
      } catch {
        /* corrupt record: key is deleted regardless */
      }
    }
    await m.exec();
  }

  /** Revoke every session of one user (deactivation, password change, incident response). */
  async destroyAllFor(subjectId: string): Promise<void> {
    const hashes = await redis.smembers(this.userKey(subjectId));
    const m = redis.multi();
    hashes.forEach((h) => m.del(this.key(h)));
    m.del(this.userKey(subjectId));
    await m.exec();
  }
}
