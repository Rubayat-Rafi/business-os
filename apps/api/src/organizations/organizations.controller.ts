import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ERROR_CODES, ORG_ROLES, PERMISSIONS } from "@businessos/shared";
import { z } from "zod";
import { CurrentPrincipal, PlatformAdminOnly, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { hashPassword } from "../common/crypto.js";
import { AuditService } from "../common/audit.service.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createOrgSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{3,50}$/),
  name: z.string().min(2).max(120),
  industryVertical: z.string().min(2).max(64).default("retail_fuel"),
});

const inviteMemberSchema = z.object({
  email: z.string().email(),
  displayName: z.string().min(1).max(120),
  role: z.enum(ORG_ROLES),
  locationIds: z.array(z.string().uuid()).default([]),
  temporaryPassword: z.string().min(8).default("BusinessOS-Temp-2026!"),
});

const createSupportGrantSchema = z.object({
  platformAdminEmail: z.string().email().default("founder@businessos.local"),
  reason: z.string().min(5).max(300),
  scope: z.enum(["read_documents", "read_diagnostics"]).default("read_documents"),
  durationMinutes: z.number().int().min(5).max(120).default(30),
});

@ApiTags("Organizations & Memberships")
@ApiBearerAuth()
@Controller()
export class OrganizationsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get("organizations")
  async listOrganizations(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    if (principal.isPlatformAdmin) {
      return this.prisma.organization.findMany({
        select: { id: true, slug: true, name: true, industryVertical: true, status: true, createdAt: true },
        orderBy: { name: "asc" },
      });
    }
    const memberships = await this.prisma.membership.findMany({
      where: { userId: principal.userId, status: "active" },
      include: { organization: true },
    });
    return memberships.map((m) => ({
      id: m.organization.id,
      slug: m.organization.slug,
      name: m.organization.name,
      industryVertical: m.organization.industryVertical,
      status: m.organization.status,
      role: m.role,
    }));
  }

  @PlatformAdminOnly()
  @Post("organizations")
  async createOrganization(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createOrgSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const existing = await this.prisma.organization.findUnique({ where: { slug: parsed.data.slug } });
    if (existing) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: "Organization slug already exists",
      });
    }
    const org = await this.prisma.organization.create({
      data: {
        slug: parsed.data.slug,
        name: parsed.data.name,
        industryVertical: parsed.data.industryVertical,
      },
    });
    await this.audit.record({
      organizationId: org.id,
      actorUserId: principal.userId,
      action: "organization.created",
      targetType: "organization",
      targetId: org.id,
      correlationId: principal.correlationId,
      metadata: { slug: org.slug },
    });
    return org;
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get("organizations/members")
  async listMembers(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    const rows = await this.prisma.membership.findMany({
      where: { organizationId: orgId, status: "active" },
      include: {
        user: { select: { id: true, email: true, displayName: true } },
        locationMemberships: {
          include: { location: { select: { id: true, code: true, name: true } } },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => ({
      userId: r.userId,
      role: r.role,
      email: r.user.email,
      displayName: r.user.displayName,
      locationIds: r.locationMemberships.map((lm) => lm.locationId),
      locations: r.locationMemberships.map((lm) => lm.location),
    }));
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_USERS)
  @Post("memberships/invite")
  async inviteMember(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = inviteMemberSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const email = parsed.data.email.trim().toLowerCase();

    // Verify any requested locationIds actually belong to THIS organization!
    if (parsed.data.locationIds.length > 0) {
      const validLocs = await this.prisma.location.findMany({
        where: { organizationId: orgId, id: { in: parsed.data.locationIds } },
        select: { id: true },
      });
      if (validLocs.length !== parsed.data.locationIds.length) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
          message: "One or more locationIds do not belong to the active organization",
        });
      }
    }

    let user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      user = await this.prisma.user.create({
        data: {
          email,
          displayName: parsed.data.displayName,
          passwordHash: hashPassword(parsed.data.temporaryPassword),
        },
      });
    }

    const membership = await this.prisma.membership.upsert({
      where: { organizationId_userId: { organizationId: orgId, userId: user.id } },
      update: { role: parsed.data.role, status: "active" },
      create: {
        organizationId: orgId,
        userId: user.id,
        role: parsed.data.role,
        invitedById: principal.userId,
      },
    });

    await this.prisma.locationMembership.deleteMany({
      where: { membershipId: membership.id },
    });
    for (const locId of parsed.data.locationIds) {
      await this.prisma.locationMembership.create({
        data: { organizationId: orgId, membershipId: membership.id, locationId: locId },
      });
    }

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "membership.invited",
      targetType: "membership",
      targetId: membership.id,
      correlationId: principal.correlationId,
      metadata: { targetUserId: user.id, role: parsed.data.role, locationIds: parsed.data.locationIds },
    });

    return {
      membershipId: membership.id,
      userId: user.id,
      email: user.email,
      role: membership.role,
      locationIds: parsed.data.locationIds,
    };
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_USERS)
  @Delete("organizations/members/:userId")
  async removeMember(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("userId") userId: string,
  ) {
    if (!z.string().uuid().safeParse(userId).success) {
      throw new BadRequestException("Invalid userId");
    }
    const orgId = principal.organizationId!;
    const membership = await this.prisma.membership.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
    });
    if (!membership) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Team member not found" });
    }
    if (membership.role === "org_owner") {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION,
        message: "Organization owner cannot be deleted.",
      });
    }
    if (membership.userId === principal.userId) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION,
        message: "You cannot delete your own access.",
      });
    }

    await this.prisma.membership.delete({ where: { id: membership.id } });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "membership.removed",
      targetType: "membership",
      targetId: membership.id,
      correlationId: principal.correlationId,
      metadata: { targetUserId: userId, role: membership.role },
    });

    return { deleted: true, userId };
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.SUPPORT_GRANT_MANAGE)
  @Post("support-grants")
  async createSupportGrant(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createSupportGrantSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const adminUser = await this.prisma.user.findUnique({
      where: { email: parsed.data.platformAdminEmail.trim().toLowerCase() },
    });
    if (!adminUser || !adminUser.isPlatformAdmin) {
      throw new NotFoundException({
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: "Target platform administrator account not found",
      });
    }

    const expiresAt = new Date(Date.now() + parsed.data.durationMinutes * 60 * 1000);
    const grant = await this.prisma.supportGrant.create({
      data: {
        organizationId: principal.organizationId!,
        grantedByUserId: principal.userId,
        platformAdminUserId: adminUser.id,
        reason: parsed.data.reason,
        scope: parsed.data.scope,
        expiresAt,
      },
    });

    await this.audit.record({
      organizationId: principal.organizationId!,
      actorUserId: principal.userId,
      action: "support_grant.created",
      targetType: "support_grant",
      targetId: grant.id,
      correlationId: principal.correlationId,
      metadata: { platformAdminUserId: adminUser.id, expiresAt: expiresAt.toISOString(), reason: parsed.data.reason },
    });

    return grant;
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.SUPPORT_GRANT_MANAGE)
  @Post("support-grants/:id/revoke")
  async revokeSupportGrant(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const grant = await this.prisma.supportGrant.findFirst({
      where: { id, organizationId: principal.organizationId! },
    });
    if (!grant) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Support grant not found" });
    }
    const updated = await this.prisma.supportGrant.update({
      where: { id: grant.id },
      data: { revokedAt: new Date() },
    });
    await this.audit.record({
      organizationId: principal.organizationId!,
      actorUserId: principal.userId,
      action: "support_grant.revoked",
      targetType: "support_grant",
      targetId: grant.id,
      correlationId: principal.correlationId,
    });
    return updated;
  }
}
