import {
  Injectable,
  Inject,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ERROR_CODES, getPermissionsForRole, type OrgRole, type Permission } from "@businessos/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { verifySessionToken } from "./crypto.js";
import type { AuthenticatedPrincipal } from "./auth.types.js";
import {
  PLATFORM_ADMIN_ONLY_KEY,
  PUBLIC_ROUTE_KEY,
  REQUIRE_TENANT_SCOPE_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from "./decorators.js";

@Injectable()
export class AuthAndRbacGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      query?: Record<string, string | undefined>;
      correlationId?: string;
      principal?: AuthenticatedPrincipal;
    }>();

    const authHeader = req.headers["authorization"];
    const bearer = typeof authHeader === "string" && authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : null;

    if (!bearer) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_MISSING,
        message: "Authentication bearer token is required",
      });
    }

    const payload = verifySessionToken(bearer);
    if (!payload) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: "Invalid or expired authentication token",
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    if (!user || user.status !== "active") {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: "User account is inactive or missing",
      });
    }

    // Determine requested tenant scope: header X-Organization-Id or token orgId.
    // NEVER trust an organizationId without verifying DB membership or SupportGrant.
    const headerOrgRaw = req.headers["x-organization-id"];
    const requestedOrgId =
      typeof headerOrgRaw === "string" && headerOrgRaw.trim().length > 0
        ? headerOrgRaw.trim()
        : payload.orgId;

    let resolvedOrgId: string | null = null;
    let resolvedRole: OrgRole | null = null;
    let allowedLocationIds: string[] | "ALL" = [];
    let activeSupportGrantId: string | null = null;

    if (requestedOrgId) {
      const membership = await this.prisma.membership.findUnique({
        where: {
          organizationId_userId: {
            organizationId: requestedOrgId,
            userId: user.id,
          },
        },
        include: {
          locationMemberships: true,
        },
      });

      if (membership && membership.status === "active") {
        resolvedOrgId = membership.organizationId;
        resolvedRole = membership.role as OrgRole;
        allowedLocationIds =
          membership.role === "org_owner"
            ? "ALL"
            : membership.locationMemberships.map((lm) => lm.locationId);
      } else if (user.isPlatformAdmin) {
        // Platform admin without explicit tenant membership cannot access tenant operational data
        // unless an active, non-revoked, non-expired SupportGrant exists for that organization.
        const grant = await this.prisma.supportGrant.findFirst({
          where: {
            organizationId: requestedOrgId,
            platformAdminUserId: user.id,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          orderBy: { createdAt: "desc" },
        });
        if (grant) {
          resolvedOrgId = requestedOrgId;
          resolvedRole = "reviewer_accountant";
          allowedLocationIds = "ALL";
          activeSupportGrantId = grant.id;
        } else {
          // If the endpoint requires tenant scope, deny below; if it's a founder-only admin/config route,
          // keep requestedOrgId ONLY for founder configuration routes when platformAdminOnly is set!
          resolvedOrgId = null;
        }
      } else {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE,
          message: "Access denied: user does not belong to the requested organization",
        });
      }
    }

    const principal: AuthenticatedPrincipal = {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      isPlatformAdmin: user.isPlatformAdmin,
      organizationId: resolvedOrgId,
      role: resolvedRole,
      allowedLocationIds,
      activeSupportGrantId,
      correlationId: req.correlationId ?? "unknown",
    };
    req.principal = principal;

    const platformAdminOnly = this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (platformAdminOnly && !principal.isPlatformAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_FOUNDER_ONLY,
        message: "Only the founder platform administrator can perform this action",
      });
    }

    const requireTenantScope = this.reflector.getAllAndOverride<boolean>(REQUIRE_TENANT_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requireTenantScope && !principal.organizationId) {
      if (principal.isPlatformAdmin && requestedOrgId) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_SUPPORT_GRANT_REQUIRED,
          message: "Platform admin access to tenant operational data requires an active, audited support grant",
        });
      }
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE,
        message: "Active organization membership scope is required for this endpoint",
      });
    }

    const requiredPermissions =
      this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (requiredPermissions.length > 0) {
      const effectivePermissions = new Set<Permission>(
        principal.role
          ? getPermissionsForRole(principal.role, principal.isPlatformAdmin)
          : principal.isPlatformAdmin
            ? getPermissionsForRole("reviewer_accountant", true)
            : [],
      );
      for (const perm of requiredPermissions) {
        if (!effectivePermissions.has(perm)) {
          throw new ForbiddenException({
            code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION,
            message: `Missing required permission: ${perm}`,
          });
        }
      }
    }

    return true;
  }
}
