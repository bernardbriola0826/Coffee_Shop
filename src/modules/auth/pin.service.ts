import { Errors } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import type { AuthenticatedStaff } from '../../types/fastify';
import { recordAudit } from '../audit/audit.service';
import { LoginThrottle } from './login-throttle';
import { hashPassword, verifyPassword } from './password';
import { staffSessions } from './sessions';

const throttle = new LoginThrottle('staff');
// Short PINs are weak by nature, so they can only switch into low-privilege roles.
const PIN_ROLES = ['CASHIER', 'KITCHEN_STAFF'] as const;

export const pinService = {
  async setPin(actor: AuthenticatedStaff, targetId: string, pin: string, ip: string) {
    const target = await prisma.staffUser.findUnique({ where: { id: targetId }, select: { id: true, role: true } });
    if (!target) throw Errors.notFound('Staff user');
    if (!(PIN_ROLES as readonly string[]).includes(target.role)) throw Errors.badRequest('PINs can only be set for cashiers and kitchen staff', 'PIN_NOT_ALLOWED');
    const pinHash = await hashPassword(pin);
    await prisma.$transaction(async (tx) => {
      await tx.staffUser.update({ where: { id: targetId }, data: { pinHash } });
      await recordAudit(tx, { actorType: 'STAFF', actorId: actor.id, action: 'staff.pin_set', entityType: 'StaffUser', entityId: targetId, ip });
    });
  },

  /** Names shown on the terminal's "switch user" screen. */
  listSwitchable: () =>
    prisma.staffUser.findMany({
      where: { isActive: true, pinHash: { not: null }, role: { in: [...PIN_ROLES] } },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    }),

  /** Called from an already-authenticated terminal session. Issues a fresh session for the target. */
  async switchUser(current: AuthenticatedStaff, userId: string, pin: string, ctx: { ip: string; ua?: string }) {
    const key = `pin:${userId}`;
    await throttle.assertAllowed(key);
    const user = await prisma.staffUser.findUnique({ where: { id: userId } });
    const ok = await verifyPassword(user?.pinHash, pin);
    if (!user || !ok || !user.isActive || !(PIN_ROLES as readonly string[]).includes(user.role)) {
      await throttle.recordFailure(key);
      throw Errors.unauthorized('Invalid PIN');
    }
    await throttle.reset(key);
    await staffSessions.destroy(current.sessionToken);
    const { token, data } = await staffSessions.create(user.id, ctx);
    await prisma.$transaction((tx) =>
      recordAudit(tx, { actorType: 'STAFF', actorId: user.id, action: 'staff.pin_switch', entityType: 'StaffUser', entityId: user.id, metadata: { fromStaffId: current.id }, ip: ctx.ip }),
    );
    return { token, csrfToken: data.csrf, user: { id: user.id, email: user.email, name: user.name, role: user.role } };
  },
};
