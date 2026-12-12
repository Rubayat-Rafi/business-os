import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ERROR_CODES, INVENTORY_AUTHORITY_MODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { AuditService } from "../common/audit.service.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createLocationSchema = z.object({
  code: z.string().regex(/^[A-Z0-9_-]{2,24}$/),
  name: z.string().min(2).max(120),
  address: z.string().max(250).optional(),
  timezone: z.string().min(2).max(64).default("America/Chicago"),
  locationType: z.string().min(2).max(64).default("gas_convenience"),
  inventoryAuthorityMode: z.enum(INVENTORY_AUTHORITY_MODES).default("businessos_ledger"),
  externalMappings: z.record(z.unknown()).default({}),
});

const updateLocationSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  address: z.string().max(250).optional(),
  timezone: z.string().min(2).max(64).optional(),
  inventoryAuthorityMode: z.enum(INVENTORY_AUTHORITY_MODES).optional(),
  externalMappings: z.record(z.unknown()).optional(),
});

@ApiTags("Locations (Dynamic Stores)")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("locations")
export class LocationsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get()
  async listLocations(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    const where: Prisma.LocationWhereInput =
      principal.allowedLocationIds === "ALL"
        ? { organizationId: orgId }
        : { organizationId: orgId, id: { in: principal.allowedLocationIds } };

    return this.prisma.location.findMany({
      where,
      orderBy: { code: "asc" },
    });
  }

  @RequirePermissions(PERMISSIONS.LOCATION_CREATE)
  @Post()
  async createLocation(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createLocationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const existing = await this.prisma.location.findUnique({
      where: { organizationId_code: { organizationId: orgId, code: parsed.data.code } },
    });
    if (existing) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: `Location code "${parsed.data.code}" already exists in this organization`,
      });
    }

    const location = await this.prisma.location.create({
      data: {
        organizationId: orgId,
        code: parsed.data.code,
        name: parsed.data.name,
        address: parsed.data.address ?? null,
        timezone: parsed.data.timezone,
        locationType: parsed.data.locationType,
        inventoryAuthorityMode: parsed.data.inventoryAuthorityMode,
        externalMappings: parsed.data.externalMappings as Prisma.InputJsonValue,
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "location.created",
      targetType: "location",
      targetId: location.id,
      correlationId: principal.correlationId,
      metadata: { code: location.code, inventoryAuthorityMode: location.inventoryAuthorityMode },
    });

    return location;
  }

  @RequirePermissions(PERMISSIONS.LOCATION_UPDATE)
  @Patch(":id")
  async updateLocation(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateLocationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(id)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "Access denied to this location",
      });
    }

    const existing = await this.prisma.location.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!existing) {
      throw new NotFoundException({
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: "Location not found",
      });
    }

    // Only founder platformAdmin can alter inventoryAuthorityMode (v1.1 Section 13 founder decision)
    if (parsed.data.inventoryAuthorityMode && !principal.isPlatformAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_FOUNDER_ONLY,
        message: "Only the founder platform administrator may configure authoritative inventory mode",
      });
    }

    const updated = await this.prisma.location.update({
      where: { id: existing.id },
      data: {
        name: parsed.data.name ?? existing.name,
        address: parsed.data.address !== undefined ? parsed.data.address : existing.address,
        timezone: parsed.data.timezone ?? existing.timezone,
        inventoryAuthorityMode: parsed.data.inventoryAuthorityMode ?? existing.inventoryAuthorityMode,
        externalMappings:
          parsed.data.externalMappings !== undefined
            ? (parsed.data.externalMappings as Prisma.InputJsonValue)
            : (existing.externalMappings as Prisma.InputJsonValue),
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "location.updated",
      targetType: "location",
      targetId: updated.id,
      correlationId: principal.correlationId,
    });

    return updated;
  }
}
