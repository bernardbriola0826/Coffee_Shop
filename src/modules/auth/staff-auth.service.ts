import { prisma } from '../../lib/prisma';
import { sha256Hex } from '../../lib/crypto';
import { Errors } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { LoginThrottle } from './login-throttle';
import { verifyPassword } from './password';
import { staffSessions } from './sessions';

const throttle = new LoginThrottle('staff');

export const staffAuthService = {
  async login(
    input: { email: string; password: string },
    ctx: { ip: string; ua?: string; log: { warn: (o: object, m: string) => void } },
  ) {
    const email = input.email.trim().toLowerCase();
    await throttle.assertAllowed(email);

    const user = await prisma.staffUser.findUnique({ where: { email } });
    const passwordOk = await verifyPassword(user?.passwordHash, input.password);

    if (!user || !passwordOk || !user.isActive) {
      await throttle.recordFailure(email);
      // Log a hash, never the raw email or password.
      ctx.log.warn({ emailHash: sha256Hex(email).slice(0, 12), ip: ctx.ip }, 'staff login failed');
      throw Errors.unauthorized('Invalid email or password');
    }

    await throttle.reset(email);
    const { token, data } = await staffSessions.create(user.id, { ip: ctx.ip, ua: ctx.ua });

    await prisma.$transaction(async (tx) => {
      await tx.staffUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await recordAudit(tx, { actorType: 'STAFF', actorId: user.id, action: 'staff.login', entityType: 'StaffUser', entityId: user.id, ip: ctx.ip });
    });

    return {
      token,
      csrfToken: data.csrf,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    };
  },

  async logout(token: string) {
    await staffSessions.destroy(token);
  },
};
