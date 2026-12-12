import type { OrgRole } from "./enums.js";

/**
 * Canonical permission keys across BusinessOS.
 * v1.1 Binding Rule: Application configuration mutations (`config:write`, `config:publish`)
 * are strictly reserved for `platform_admin` (founder) ONLY.
 */
export const PERMISSIONS = {
  // Platform-admin-only configuration & admin controls
  CONFIG_WRITE: "config:write",
  CONFIG_PUBLISH: "config:publish",
  ADMIN_METRICS_READ: "admin:metrics:read",

  // Organization & location management
  ORG_READ: "org:read",
  ORG_MANAGE_USERS: "org:manage_users",
  LOCATION_CREATE: "location:create",
  LOCATION_UPDATE: "location:update",
  SUPPORT_GRANT_MANAGE: "support_grant:manage",
  CONFIG_REQUEST_CREATE: "config_request:create",

  // Operational modules
  DOCUMENT_READ: "document:read",
  DOCUMENT_WRITE: "document:write",
  DOCUMENT_EXPORT: "document:export",
  FUEL_READ: "fuel:read",
  FUEL_WRITE: "fuel:write",
  /** Log a fuel delivery at one's own store. Gives no access to invoices, prices paid or checks. */
  FUEL_DELIVERY_LOG: "fuel:delivery:log",
  FUEL_DISPUTE_APPROVE: "fuel:dispute:approve",
  INVENTORY_READ: "inventory:read",
  INVENTORY_WRITE: "inventory:write",
  WORKFORCE_READ_SELF: "workforce:read_self",
  WORKFORCE_READ_ALL: "workforce:read_all",
  WORKFORCE_APPROVE: "workforce:approve",
  INTEGRATION_CONNECT: "integration:connect",
  INGEST_PUSH: "ingest:push",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ROLE_PERMISSION_MAP: Record<OrgRole, readonly Permission[]> = {
  org_owner: [
    PERMISSIONS.ORG_READ,
    PERMISSIONS.ORG_MANAGE_USERS,
    PERMISSIONS.LOCATION_CREATE,
    PERMISSIONS.LOCATION_UPDATE,
    PERMISSIONS.SUPPORT_GRANT_MANAGE,
    PERMISSIONS.CONFIG_REQUEST_CREATE,
    PERMISSIONS.DOCUMENT_READ,
    PERMISSIONS.DOCUMENT_WRITE,
    PERMISSIONS.DOCUMENT_EXPORT,
    PERMISSIONS.FUEL_READ,
    PERMISSIONS.FUEL_WRITE,
    PERMISSIONS.FUEL_DELIVERY_LOG,
    PERMISSIONS.FUEL_DISPUTE_APPROVE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_WRITE,
    PERMISSIONS.WORKFORCE_READ_SELF,
    PERMISSIONS.WORKFORCE_READ_ALL,
    PERMISSIONS.WORKFORCE_APPROVE,
    PERMISSIONS.INTEGRATION_CONNECT,
  ],
  regional_manager: [
    PERMISSIONS.ORG_READ,
    PERMISSIONS.LOCATION_UPDATE,
    PERMISSIONS.CONFIG_REQUEST_CREATE,
    PERMISSIONS.DOCUMENT_READ,
    PERMISSIONS.DOCUMENT_WRITE,
    PERMISSIONS.DOCUMENT_EXPORT,
    PERMISSIONS.FUEL_READ,
    PERMISSIONS.FUEL_WRITE,
    PERMISSIONS.FUEL_DELIVERY_LOG,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_WRITE,
    PERMISSIONS.WORKFORCE_READ_SELF,
    PERMISSIONS.WORKFORCE_READ_ALL,
    PERMISSIONS.WORKFORCE_APPROVE,
  ],
  store_manager: [
    PERMISSIONS.ORG_READ,
    PERMISSIONS.CONFIG_REQUEST_CREATE,
    PERMISSIONS.DOCUMENT_READ,
    PERMISSIONS.DOCUMENT_WRITE,
    PERMISSIONS.FUEL_READ,
    PERMISSIONS.FUEL_WRITE,
    PERMISSIONS.FUEL_DELIVERY_LOG,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_WRITE,
    PERMISSIONS.WORKFORCE_READ_SELF,
    PERMISSIONS.WORKFORCE_READ_ALL,
    PERMISSIONS.WORKFORCE_APPROVE,
  ],
  reviewer_accountant: [
    PERMISSIONS.ORG_READ,
    PERMISSIONS.DOCUMENT_READ,
    PERMISSIONS.DOCUMENT_EXPORT,
    PERMISSIONS.FUEL_READ,
    PERMISSIONS.INVENTORY_READ,
  ],
  employee: [
    PERMISSIONS.ORG_READ,
    PERMISSIONS.WORKFORCE_READ_SELF,
    PERMISSIONS.FUEL_DELIVERY_LOG,
  ],
  connector_service: [
    PERMISSIONS.INGEST_PUSH,
    PERMISSIONS.INVENTORY_WRITE,
  ],
};

export function roleHasPermission(role: OrgRole, permission: Permission): boolean {
  return ROLE_PERMISSION_MAP[role]?.includes(permission) ?? false;
}

export function isPlatformAdminOnlyPermission(permission: Permission): boolean {
  return (
    permission === PERMISSIONS.CONFIG_WRITE ||
    permission === PERMISSIONS.CONFIG_PUBLISH ||
    permission === PERMISSIONS.ADMIN_METRICS_READ
  );
}

export function getPermissionsForRole(role: OrgRole, isPlatformAdmin: boolean): Permission[] {
  const base = new Set<Permission>(ROLE_PERMISSION_MAP[role] ?? []);
  if (isPlatformAdmin) {
    base.add(PERMISSIONS.CONFIG_WRITE);
    base.add(PERMISSIONS.CONFIG_PUBLISH);
    base.add(PERMISSIONS.ADMIN_METRICS_READ);
  }
  return Array.from(base);
}
