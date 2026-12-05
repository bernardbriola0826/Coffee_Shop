import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireCustomer } from '../auth/guards';
import { loginPasswordSchema, newPasswordSchema } from '../auth/password';
import { COOKIES } from '../auth/sessions';
import { customerAuthService } from './customer-auth.service';

const registerBody = z
  .object({
    email: z.string().email().max(254),
    name: z.string().trim().min(1).max(100),
    phone: z.string().trim().regex(/^[0-9+()\-\s]{7,20}$/).optional(),
    password: newPasswordSchema(10),
  })
  .strict();
const loginBody = z.object({ email: z.string().email().max(254), password: loginPasswordSchema }).strict();

export const customerAuthRoutes: FastifyPluginAsync = async (app) => {
  const ctx = (req: { ip: string; headers: Record<string, unknown> }) => ({
    ip: req.ip,
    ua: typeof req.headers['user-agent'] === 'string' ? (req.headers['user-agent'] as string) : undefined,
  });

  app.post('/register', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const r = await customerAuthService.register(registerBody.parse(req.body), ctx(req));
    reply.setCookie(COOKIES.customer.name, r.token, COOKIES.customer.options);
    return reply.code(201).send({ data: { user: r.user, csrfToken: r.csrfToken } });
  });

  app.post('/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const r = await customerAuthService.login(loginBody.parse(req.body), ctx(req));
    reply.setCookie(COOKIES.customer.name, r.token, COOKIES.customer.options);
    return { data: { user: r.user, csrfToken: r.csrfToken } };
  });

  app.post('/logout', { preHandler: [requireCustomer] }, async (req, reply) => {
    await customerAuthService.logout(req.customer!.sessionToken);
    reply.clearCookie(COOKIES.customer.name, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: [requireCustomer] }, async (req) => {
    const { id, email, name, csrfToken } = req.customer!;
    return { data: { user: { id, email, name }, csrfToken } };
  });
};
