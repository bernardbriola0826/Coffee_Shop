import type { ActorType, Prisma } from '@prisma/client';
import { computeAuditHash, GENESIS_HASH } from './audit.canonical';

export interface AuditEntry {
  actorType: ActorType;
  actorId?: string | null;
  action: string; // e.g. "staff.role_change", "order.refund"
  entityType?: string;
  entityId?: string;
  metadata?: Record<string, unknown>; // never put passwords, tokens or card data here
  ip?: string;
}

const AUDIT_LOCK_KEY = 727001;

/**
 * Appends to the hash chain INSIDE the caller's transaction, so the business change and
 * its audit record commit or roll back together. An advisory lock serialises chain writes;
 * audited actions are low-volume, so the contention is acceptable.
 */
export async function recordAudit(tx: Prisma.TransactionClient, e: AuditEntry): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_LOCK_KEY})`;
  const last = await tx.auditLog.findFirst({ orderBy: { id: 'desc' }, select: { hash: true } });
  const prevHash = last?.hash ?? GENESIS_HASH;
  const createdAt = new Date();

  const fields = {
    actorType: e.actorType,
    actorId: e.actorId ?? null,
    action: e.action,
    entityType: e.entityType ?? null,
    entityId: e.entityId ?? null,
    metadata: e.metadata ?? null,
    ip: e.ip ?? null,
    createdAt: createdAt.toISOString(),
  };

  await tx.auditLog.create({
    data: {
      actorType: fields.actorType,
      actorId: fields.actorId,
      action: fields.action,
      entityType: fields.entityType,
      entityId: fields.entityId,
      metadata: (fields.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      ip: fields.ip,
      prevHash,
      hash: computeAuditHash(prevHash, fields),
      createdAt,
    },
  });
}
