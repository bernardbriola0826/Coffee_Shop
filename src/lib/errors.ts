export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const Errors = {
  badRequest: (message: string, code = 'BAD_REQUEST', details?: unknown) => new AppError(400, code, message, details),
  unauthorized: (message = 'Authentication required') => new AppError(401, 'UNAUTHENTICATED', message),
  forbidden: (code = 'FORBIDDEN', message = 'Insufficient permissions') => new AppError(403, code, message),
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`),
  conflict: (code: string, message: string) => new AppError(409, code, message),
  tooMany: (retryAfterSeconds: number) =>
    new AppError(429, 'LOGIN_LOCKED', 'Too many failed attempts. Try again later.', { retryAfterSeconds }),
};
