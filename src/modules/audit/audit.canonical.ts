import { sha256Hex } from '../../lib/crypto';

export const GENESIS_HASH = '0'.repeat(64);

/** Deterministic JSON (sorted keys, undefined dropped) so hashes survive a jsonb round-trip. */
export function canonicalize(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalize).join(',')}]`;
  const o = v as Record<string, unknown>;
  const body = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalize(o[k])}`)
    .join(',');
  return `{${body}}`;
}

export interface AuditHashInput {
  actorType: string;
  actorId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  metadata: unknown;
  ip: string | null;
  createdAt: string; // ISO
}

export const computeAuditHash = (prevHash: string, input: AuditHashInput): string =>
  sha256Hex(prevHash + canonicalize(input));
