import type { CookieSerializeOptions } from '@fastify/cookie';
import { env, isProd } from '../../config/env';
import { SessionStore, type SessionKind } from './session.store';

export const staffSessions = new SessionStore('staff', env.STAFF_SESSION_IDLE_SECONDS, env.STAFF_SESSION_ABSOLUTE_SECONDS);
export const customerSessions = new SessionStore(
  'customer',
  env.CUSTOMER_SESSION_IDLE_SECONDS,
  env.CUSTOMER_SESSION_ABSOLUTE_SECONDS,
);

// Distinct cookie names per principal. The __Host- prefix (prod) pins the cookie to this exact
// origin, Secure, Path=/, with no Domain attribute, which blocks sibling-subdomain injection.
const prefix = isProd ? '__Host-' : '';

export const COOKIES: Record<SessionKind, { name: string; options: CookieSerializeOptions }> = {
  staff: {
    name: `${prefix}staff_sid`,
    options: {
      httpOnly: true,
      secure: isProd,
      sameSite: 'strict',
      path: '/',
      maxAge: env.STAFF_SESSION_ABSOLUTE_SECONDS,
    },
  },
  customer: {
    name: `${prefix}cust_sid`,
    options: {
      httpOnly: true,
      secure: isProd,
      // Lax so customers returning from a payment-provider redirect stay signed in.
      // State-changing requests are still protected by the CSRF header + Origin check.
      sameSite: 'lax',
      path: '/',
      maxAge: env.CUSTOMER_SESSION_ABSOLUTE_SECONDS,
    },
  },
};
