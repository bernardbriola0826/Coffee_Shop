import { describe, expect, it } from 'vitest';
import { canonicalize, computeAuditHash, GENESIS_HASH } from '../src/modules/audit/audit.canonical';

const base = { actorType: 'STAFF', actorId: 'a', action: 'x', entityType: null, entityId: null, ip: null, createdAt: '2026-01-01T00:00:00.000Z' };

describe('audit hash chain', () => {
  it('canonicalisation ignores key order and undefined', () => {
    expect(canonicalize({ b: 1, a: { d: 2, c: undefined } })).toBe(canonicalize({ a: { d: 2 }, b: 1 }));
  });
  it('hash changes if any field or the previous hash changes (tamper evidence)', () => {
    const h = computeAuditHash(GENESIS_HASH, { ...base, metadata: { to: 'MANAGER' } });
    expect(computeAuditHash(GENESIS_HASH, { ...base, metadata: { to: 'SUPER_ADMIN' } })).not.toBe(h);
    expect(computeAuditHash('1'.repeat(64), { ...base, metadata: { to: 'MANAGER' } })).not.toBe(h);
  });
});
