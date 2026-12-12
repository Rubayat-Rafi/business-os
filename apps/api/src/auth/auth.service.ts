import { Inject, Injectable, UnauthorizedException, ForbiddenException } from "@nestjs/common";
import { ERROR_CODES, getPermissionsForRole, type OrgRole } from "@businessos/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../common/audit.service.js";
import { signSessionToken, verifyPassword } from "../common/crypto.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async login(email: string, password: string, organizationId?: string, correlationId?: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: {
        memberships: {
          where: { status: "active" },
          include: { organization: true, locationMemberships: true },
        },
      },
    });

    if (!user || user.status !== "active" || !verifyPassword(password, user.passwordHash)) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_INVALID_CREDENTIALS,
        message: "Invalid email or password",
      });
    }

    let selectedOrgId: string | null = null;
    if (organizationId) {
      const hasMembership = user.memberships.some((m) => m.organizationId === organizationId);
      if (!hasMembership && !user.isPlatformAdmin) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE,
          message: "User is not a member of the requested organization",
        });
      }
      if (hasMembership) {
        selectedOrgId = organizationId;
      }
    } else if (user.memberships.length > 0) {
      selectedOrgId = user.memberships[0]!.organizationId;
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const ttl = Number(process.env.AUTH_TOKEN_TTL_SECONDS ?? "3600");
    const accessToken = signSessionToken({ sub: user.id, orgId: selectedOrgId }, ttl);

    await this.audit.record({
      organizationId: selectedOrgId,
      actorUserId: user.id,
      action: "auth.login",
      targetType: "user",
      targetId: user.id,
      correlationId,
      metadata: { isPlatformAdmin: user.isPlatformAdmin },
    });

    return {
      accessToken,
      tokenType: "Bearer",
      expiresIn: ttl,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      activeOrganizationId: selectedOrgId,
      memberships: user.memberships.map((m) => ({
        organizationId: m.organizationId,
        organizationName: m.organization.name,
        organizationSlug: m.organization.slug,
        role: m.role,
      })),
    };
  }

  async switchOrganization(principal: AuthenticatedPrincipal, targetOrgId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: {
        organizationId_userId: {
          organizationId: targetOrgId,
          userId: principal.userId,
        },
      },
    });
    if (!membership || membership.status !== "active") {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE,
        message: "Cannot switch to an organization without active membership",
      });
    }
    const ttl = Number(process.env.AUTH_TOKEN_TTL_SECONDS ?? "3600");
    const accessToken = signSessionToken({ sub: principal.userId, orgId: targetOrgId }, ttl);
    return { accessToken, tokenType: "Bearer", expiresIn: ttl, activeOrganizationId: targetOrgId };
  }

  async getMe(principal: AuthenticatedPrincipal) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId: principal.userId, status: "active" },
      include: {
        organization: true,
        locationMemberships: { include: { location: true } },
      },
    });

    const activeMembership = principal.organizationId
      ? memberships.find((m) => m.organizationId === principal.organizationId)
      : null;

    let accessibleLocations: Array<{ id: string; code: string; name: string; inventoryAuthorityMode: string }> = [];
    if (principal.organizationId) {
      if (principal.allowedLocationIds === "ALL") {
        accessibleLocations = await this.prisma.location.findMany({
          where: { organizationId: principal.organizationId, status: "active" },
          select: { id: true, code: true, name: true, inventoryAuthorityMode: true },
          orderBy: { code: "asc" },
        });
      } else {
        accessibleLocations = await this.prisma.location.findMany({
          where: {
            organizationId: principal.organizationId,
            id: { in: principal.allowedLocationIds },
            status: "active",
          },
          select: { id: true, code: true, name: true, inventoryAuthorityMode: true },
          orderBy: { code: "asc" },
        });
      }
    }

    const effectivePermissions = principal.role
      ? getPermissionsForRole(principal.role as OrgRole, principal.isPlatformAdmin)
      : principal.isPlatformAdmin
        ? getPermissionsForRole("reviewer_accountant", true)
        : [];

    return {
      user: {
        id: principal.userId,
        email: principal.email,
        displayName: principal.displayName,
        isPlatformAdmin: principal.isPlatformAdmin,
      },
      activeOrganizationId: principal.organizationId,
      activeRole: principal.role ?? activeMembership?.role ?? null,
      activeSupportGrantId: principal.activeSupportGrantId,
      permissions: effectivePermissions,
      accessibleLocations,
      memberships: memberships.map((m) => ({
        organizationId: m.organizationId,
        organizationName: m.organization.name,
        organizationSlug: m.organization.slug,
        role: m.role,
      })),
    };
  }
}
