import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { Errors } from '../../lib/errors';
import { LoginThrottle } from '../auth/login-throttle';
import { hashPassword, verifyPassword } from '../auth/password';
import { customerSessions } from '../auth/sessions';

const throttle = new LoginThrottle('customer');
const dto = (c: { id: string; email: string; name: string }) => ({ id: c.id, email: c.email, name: c.name });

export const customerAuthService = {
  async register(input: { email: string; name: string; phone?: string; password: string }, ctx: { ip: string; ua?: string }) {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hashPassword(input.password);
    try {
      const c = await prisma.customer.create({ data: { email, name: input.name, phone: input.phone, passwordHash } });
      const { token, data } = await customerSessions.create(c.id, ctx);
      return { token, csrfToken: data.csrf, user: dto(c) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw Errors.conflict('EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw e;
    }
  },

  async login(input: { email: string; password: string }, ctx: { ip: string; ua?: string }) {
    const email = input.email.trim().toLowerCase();
    await throttle.assertAllowed(email);
    const c = await prisma.customer.findUnique({ where: { email } });
    const ok = await verifyPassword(c?.passwordHash, input.password);
    if (!c || !ok || !c.isActive) {
      await throttle.recordFailure(email);
      throw Errors.unauthorized('Invalid email or password');
    }
    await throttle.reset(email);
    const { token, data } = await customerSessions.create(c.id, ctx);
    return { token, csrfToken: data.csrf, user: dto(c) };
  },

  logout: (token: string) => customerSessions.destroy(token),
};
