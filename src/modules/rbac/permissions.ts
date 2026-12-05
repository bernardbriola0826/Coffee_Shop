import type { StaffRole } from '@prisma/client';

export const PERMISSIONS = [
  'order:read',
  'order:create',
  'order:update_status',
  'order:void',
  'order:refund',
  'payment:take',
  'product:read',
  'product:write',
  'price:override',
  'category:write',
  'tax:write',
  'inventory:adjust',
  'shift:manage',
  'kitchen:view',
  'report:view',
  'audit:view',
  'staff:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const MANAGER: readonly Permission[] = PERMISSIONS.filter((p) => p !== 'staff:manage');

/** Single source of truth. Default-deny: a role only has what is listed here. */
export const ROLE_PERMISSIONS: Record<StaffRole, ReadonlySet<Permission>> = {
  SUPER_ADMIN: new Set(PERMISSIONS),
  MANAGER: new Set(MANAGER),
  CASHIER: new Set<Permission>([
    'order:read',
    'order:create',
    'order:update_status',
    'payment:take',
    'product:read',
    'shift:manage',
  ]),
  KITCHEN_STAFF: new Set<Permission>(['order:read', 'order:update_status', 'kitchen:view', 'product:read']),
};

export const can = (role: StaffRole, permission: Permission): boolean => ROLE_PERMISSIONS[role].has(permission);
