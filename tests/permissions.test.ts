import { describe, expect, it } from 'vitest';
import { can, PERMISSIONS } from '../src/modules/rbac/permissions';

describe('RBAC matrix', () => {
  it('SuperAdmin has every permission', () => {
    PERMISSIONS.forEach((p) => expect(can('SUPER_ADMIN', p)).toBe(true));
  });
  it('only SuperAdmin manages staff', () => {
    expect(can('MANAGER', 'staff:manage')).toBe(false);
    expect(can('CASHIER', 'staff:manage')).toBe(false);
  });
  it('cashiers cannot refund, void, override prices or view audit logs', () => {
    (['order:refund', 'order:void', 'price:override', 'audit:view'] as const).forEach((p) =>
      expect(can('CASHIER', p)).toBe(false),
    );
  });
  it('kitchen staff cannot take payments', () => {
    expect(can('KITCHEN_STAFF', 'payment:take')).toBe(false);
    expect(can('KITCHEN_STAFF', 'kitchen:view')).toBe(true);
  });
});
