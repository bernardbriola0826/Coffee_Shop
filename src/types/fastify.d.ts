import type { StaffRole } from '@prisma/client';

export interface AuthenticatedStaff {
  id: string;
  email: string;
  name: string;
  role: StaffRole;
  sessionToken: string;
  csrfToken: string;
}

export interface AuthenticatedCustomer {
  id: string;
  email: string;
  name: string;
  sessionToken: string;
  csrfToken: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    staff?: AuthenticatedStaff;
    customer?: AuthenticatedCustomer;
  }
}
