import type { FastifyPluginAsync } from 'fastify';
import { StaffRole } from '@prisma/client';
import { z } from 'zod';
import { requirePermission, requireStaff } from '../auth/guards';
import { newPasswordSchema } from '../auth/password';
import { pinService } from '../auth/pin.service';
import { staffAdminService } from './staff-admin.service';

const idParam = z.object({ id: z.string().uuid() });
const createBody = z
  .object({
    email: z.string().email().max(254),
    name: z.string().trim().min(1).max(100),
    role: z.nativeEnum(StaffRole),
    password: newPasswordSchema(12),
  })
  .strict();
const roleBody = z.object({ role: z.nativeEnum(StaffRole) }).strict();
const activeBody = z.object({ isActive: z.boolean() }).strict();

export const staffAdminRoutes: FastifyPluginAsync = async (app) => {
  // Every route here: valid STAFF session (+CSRF on writes) AND the staff:manage permission.
  app.addHook('preHandler', requireStaff);
  app.addHook('preHandler', requirePermission('staff:manage'));

  app.get('/', async () => ({ data: await staffAdminService.list() }));

  app.post('/', async (req, reply) => {
    const user = await staffAdminService.create(req.staff!, createBody.parse(req.body), req.ip);
    return reply.code(201).send({ data: user });
  });

  app.patch('/:id/role', async (req) => {
    const { id } = idParam.parse(req.params);
    return { data: await staffAdminService.changeRole(req.staff!, id, roleBody.parse(req.body).role, req.ip) };
  });

  app.put('/:id/pin', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    await pinService.setPin(req.staff!, id, z.object({ pin: z.string().regex(/^\d{4,6}$/) }).strict().parse(req.body).pin, req.ip);
    return reply.code(204).send();
  });

  app.patch('/:id/active', async (req) => {
    const { id } = idParam.parse(req.params);
    return { data: await staffAdminService.setActive(req.staff!, id, activeBody.parse(req.body).isActive, req.ip) };
  });
};
