import type { FastifyPluginAsync } from 'fastify';
import type { StaffRole } from '@prisma/client';
import { z } from 'zod';
import { ROLE_PERMISSIONS } from '../rbac/permissions';
import { requirePermission, requireStaff } from './guards';
import { loginPasswordSchema } from './password';
import { pinService } from './pin.service';
import { COOKIES } from './sessions';
import { staffAuthService } from './staff-auth.service';

const loginBody = z.object({ email: z.string().email().max(254), password: loginPasswordSchema }).strict();
const pinBody = z.object({ userId: z.string().uuid(), pin: z.string().regex(/^\d{4,6}$/) }).strict();
const permissions = (role: StaffRole) => [...ROLE_PERMISSIONS[role]];

export const staffAuthRoutes: FastifyPluginAsync = async (app) => {
  app.post('/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const result = await staffAuthService.login(loginBody.parse(req.body), { ip: req.ip, ua: req.headers['user-agent'], log: req.log });
    reply.setCookie(COOKIES.staff.name, result.token, COOKIES.staff.options);
    return { data: { user: result.user, permissions: permissions(result.user.role), csrfToken: result.csrfToken } };
  });

  app.post('/logout', { preHandler: [requireStaff] }, async (req, reply) => {
    await staffAuthService.logout(req.staff!.sessionToken);
    reply.clearCookie(COOKIES.staff.name, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: [requireStaff] }, async (req) => {
    const { id, email, name, role, csrfToken } = req.staff!;
    return { data: { user: { id, email, name, role }, permissions: permissions(role), csrfToken } };
  });

  // Quick-switch cashier on an already-signed-in terminal.
  app.get('/pin-users', { preHandler: [requireStaff, requirePermission('order:create')] }, async () => ({ data: await pinService.listSwitchable() }));
  app.post('/pin-switch', { preHandler: [requireStaff, requirePermission('order:create')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = pinBody.parse(req.body);
    const r = await pinService.switchUser(req.staff!, b.userId, b.pin, { ip: req.ip, ua: req.headers['user-agent'] });
    reply.setCookie(COOKIES.staff.name, r.token, COOKIES.staff.options);
    return { data: { user: r.user, permissions: permissions(r.user.role), csrfToken: r.csrfToken } };
  });
};
