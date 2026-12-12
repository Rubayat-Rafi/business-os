import { describe, expect, it } from "vitest";
import { getPermissionsForRole, isPlatformAdminOnlyPermission, PERMISSIONS, roleHasPermission } from "./index.js";

describe("RBAC permissions and v1.1 founder-only customization policy", () => {
  it("restricts config:write, config:publish, and admin:metrics:read to platformAdmin only", () => {
    expect(isPlatformAdminOnlyPermission(PERMISSIONS.CONFIG_WRITE)).toBe(true);
    expect(isPlatformAdminOnlyPermission(PERMISSIONS.CONFIG_PUBLISH)).toBe(true);
    expect(isPlatformAdminOnlyPermission(PERMISSIONS.ADMIN_METRICS_READ)).toBe(true);

    expect(roleHasPermission("org_owner", PERMISSIONS.CONFIG_WRITE)).toBe(false);
    expect(roleHasPermission("org_owner", PERMISSIONS.CONFIG_PUBLISH)).toBe(false);
    expect(roleHasPermission("store_manager", PERMISSIONS.CONFIG_WRITE)).toBe(false);

    const ownerPerms = getPermissionsForRole("org_owner", false);
    expect(ownerPerms).not.toContain(PERMISSIONS.CONFIG_WRITE);
    expect(ownerPerms).toContain(PERMISSIONS.CONFIG_REQUEST_CREATE);

    const founderPerms = getPermissionsForRole("reviewer_accountant", true);
    expect(founderPerms).toContain(PERMISSIONS.CONFIG_WRITE);
    expect(founderPerms).toContain(PERMISSIONS.CONFIG_PUBLISH);
  });
});
