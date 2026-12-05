import type { FastifyError, FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors';

/** One error envelope for the whole API: { error: { code, message, details?, requestId } }. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: req.id } }),
  );

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const requestId = req.id;
    const error: unknown = err;

    if (error instanceof AppError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message, details: error.details, requestId } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: error.flatten(), requestId } });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return reply.code(409).send({ error: { code: 'CONFLICT', message: 'Resource already exists', requestId } });
    }
    // Framework-generated 4xx (rate limit, malformed JSON, payload too large...).
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: err.code ?? 'REQUEST_ERROR', message: err.message, requestId } });
    }

    req.log.error({ err }, 'unhandled error'); // details stay in logs, never in the response
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong', requestId } });
  });
}
