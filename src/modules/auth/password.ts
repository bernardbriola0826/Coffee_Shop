import argon2 from 'argon2';
import { z } from 'zod';

// OWASP-recommended Argon2id baseline (19 MiB, t=2, p=1). Tune upward on production hardware.
const OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (plain: string): Promise<string> => argon2.hash(plain, OPTS);

let dummyHash: Promise<string> | undefined;

/**
 * Always performs a full Argon2 verification, even for unknown users (verifies against a dummy
 * hash), so response time does not reveal whether an account exists.
 */
export async function verifyPassword(hash: string | null | undefined, plain: string): Promise<boolean> {
  const target = hash ?? (await (dummyHash ??= argon2.hash('timing-equalisation-dummy', OPTS)));
  try {
    const ok = await argon2.verify(target, plain);
    return hash ? ok : false;
  } catch {
    return false;
  }
}

export const newPasswordSchema = (min: number) => z.string().min(min).max(128);
export const loginPasswordSchema = z.string().min(1).max(128);
