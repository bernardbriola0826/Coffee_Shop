import type { Prisma, StaffRole } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { Errors } from '../../lib/errors';
import type { AuthenticatedStaff } from '../../types/fastify';
import { recordAudit } from '../audit/audit.service';
import { hashPassword } from '../auth/password';
import { staffSessions } from '../auth/sessions';

const PUBLIC = { id: true, email: true, name: true, role: true, isActive: true, lastLoginAt: true, createdAt: true } as const;
const STAFF_ADMIN_LOCK = 727002;

async function lock(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STAFF_ADMIN_LOCK})`;
}

export const staffAdminService = {
  list: () => prisma.staffUser.findMany({ select: PUBLIC, orderBy: { createdAt: 'asc' } }),

  async create(actor: AuthenticatedStaff, input: { email: string; name: string; role: StaffRole; password: string }, ip: string) {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hashPassword(input.password); // outside the tx: keep it short
    return prisma.$transaction(async (tx) => {
      if (await tx.staffUser.findUnique({ where: { email }, select: { id: true } })) {
        throw Errors.conflict('EMAIL_TAKEN', 'A staff account with this email already exists');
      }
      const user = await tx.staffUser.create({ data: { email, name: input.name, role: input.role, passwordHash }, select: PUBLIC });
      await recordAudit(tx, { actorType: 'STAFF', actorId: actor.id, action: 'staff.create', entityType: 'StaffUser', entityId: user.id, metadata: { role: user.role }, ip });
      return user;
    });
  },

  async changeRole(actor: AuthenticatedStaff, targetId: string, role: StaffRole, ip: string) {
    return prisma.$transaction(async (tx) => {
      await lock(tx);
      const target = await tx.staffUser.findUnique({ where: { id: targetId } });
      if (!target) throw Errors.notFound('Staff user');
      if (target.id === actor.id) throw Errors.forbidden('CANNOT_MODIFY_SELF', 'You cannot change your own role');
      if (target.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN') {
        const admins = await tx.staffUser.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
        if (admins <= 1) throw Errors.conflict('LAST_SUPER_ADMIN', 'Cannot demote the last active SuperAdmin');
      }
      const updated = await tx.staffUser.update({ where: { id: targetId }, data: { role }, select: PUBLIC });
      await recordAudit(tx, { actorType: 'STAFF', actorId: actor.id, action: 'staff.role_change', entityType: 'StaffUser', entityId: targetId, metadata: { from: target.role, to: role }, ip });
      return updated;
    });
  },

  async setActive(actor: AuthenticatedStaff, targetId: string, isActive: boolean, ip: string) {
    const updated = await prisma.$transaction(async (tx) => {
      await lock(tx);
      const target = await tx.staffUser.findUnique({ where: { id: targetId } });
      if (!target) throw Errors.notFound('Staff user');
      if (target.id === actor.id) throw Errors.forbidden('CANNOT_MODIFY_SELF', 'You cannot deactivate yourself');
      if (!isActive && target.role === 'SUPER_ADMIN') {
        const admins = await tx.staffUser.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
        if (admins <= 1) throw Errors.conflict('LAST_SUPER_ADMIN', 'Cannot deactivate the last active SuperAdmin');
      }
      const user = await tx.staffUser.update({ where: { id: targetId }, data: { isActive }, select: PUBLIC });
      await recordAudit(tx, { actorType: 'STAFF', actorId: actor.id, action: isActive ? 'staff.activate' : 'staff.deactivate', entityType: 'StaffUser', entityId: targetId, ip });
      return user;
    });
    if (!isActive) await staffSessions.destroyAllFor(targetId); // kick live sessions after commit
    return updated;
  },
};
