import type { FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma';
import { safeEqual } from '../../lib/crypto';
import { Errors } from '../../lib/errors';
import { can, type Permission } from '../rbac/permissions';
import { COOKIES, customerSessions, staffSessions } from './sessions';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function verifyCsrf(req: FastifyRequest, expected: string): void {
  const sent = req.headers['x-csrf-token'];
  if (typeof sent !== 'string' || !safeEqual(sent, expected)) throw Errors.forbidden('CSRF_INVALID', 'Invalid CSRF token');
}

/**
 * STAFF guard. Reads ONLY the staff cookie and resolves it ONLY in the staff session namespace.
 * A customer session cookie is never consulted here, so a customer token is simply "no session".
 * The user is re-read from the DB each request, so role changes and deactivation apply immediately.
 */
export async function requireStaff(req: FastifyRequest): Promise<void> {
  const token = req.cookies[COOKIES.staff.name];
  if (!token) throw Errors.unauthorized();
  const session = await staffSessions.get(token);
  if (!session) throw Errors.unauthorized();

  if (UNSAFE_METHODS.has(req.method)) verifyCsrf(req, session.csrf);

  const user = await prisma.staffUser.findUnique({
    where: { id: session.subjectId },
    select: { id: true, email: true, name: true, role: true, isActive: true },
  });
  if (!user || !user.isActive) {
    await staffSessions.destroy(token);
    throw Errors.unauthorized();
  }
  req.staff = { id: user.id, email: user.email, name: user.name, role: user.role, sessionToken: token, csrfToken: session.csrf };
}

/** Use after requireStaff. All listed permissions are required (default deny). */
export const requirePermission =
  (...permissions: Permission[]) =>
  async (req: FastifyRequest): Promise<void> => {
    if (!req.staff) throw Errors.unauthorized();
    if (!permissions.every((p) => can(req.staff!.role, p))) throw Errors.forbidden();
  };

async function resolveCustomer(req: FastifyRequest): Promise<boolean> {
  const token = req.cookies[COOKIES.customer.name];
  if (!token) return false;
  const session = await customerSessions.get(token);
  if (!session) return false;

  if (UNSAFE_METHODS.has(req.method)) verifyCsrf(req, session.csrf);

  const user = await prisma.customer.findUnique({
    where: { id: session.subjectId },
    select: { id: true, email: true, name: true, isActive: true },
  });
  if (!user || !user.isActive) {
    await customerSessions.destroy(token);
    return false;
  }
  req.customer = { id: user.id, email: user.email, name: user.name, sessionToken: token, csrfToken: session.csrf };
  return true;
}

/** CUSTOMER guard: mirror image of requireStaff, separate cookie + namespace + table. */
export async function requireCustomer(req: FastifyRequest): Promise<void> {
  if (!(await resolveCustomer(req))) throw Errors.unauthorized();
}

/** For guest checkout: attaches the customer if signed in, otherwise continues anonymously. */
export async function optionalCustomer(req: FastifyRequest): Promise<void> {
  await resolveCustomer(req);
}
