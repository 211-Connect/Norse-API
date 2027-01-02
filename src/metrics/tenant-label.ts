import { TenantConfigService } from '../cms-config/tenant-config.service';

export const UNKNOWN_TENANT = 'unknown';

export function tenantLabel(
  tenantId: unknown,
  tenants: TenantConfigService,
): string {
  return typeof tenantId === 'string' && tenants.isKnownTenant(tenantId)
    ? tenantId
    : UNKNOWN_TENANT;
}
