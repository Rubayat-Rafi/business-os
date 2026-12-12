import type { OrgRole } from "@businessos/shared";

export interface AuthenticatedPrincipal {
  userId: string;
  email: string;
  displayName: string;
  isPlatformAdmin: boolean;
  organizationId: string | null;
  role: OrgRole | null;
  allowedLocationIds: string[] | "ALL";
  activeSupportGrantId: string | null;
  correlationId: string;
}
