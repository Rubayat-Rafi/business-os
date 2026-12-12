import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  createFieldDefinitionSchema,
  ERROR_CODES,
  PERMISSIONS,
  updateFieldDefinitionSchema,
} from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { CurrentPrincipal, PlatformAdminOnly, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { MetadataService } from "./metadata.service.js";

const publishSchema = z.object({
  organizationId: z.string().uuid().nullable().optional(),
});

const createConfigRequestSchema = z.object({
  moduleKey: z.string().min(2).max(64),
  requestType: z.enum(["new_field", "rename_field", "layout_change", "workflow_rule", "extraction_schema"]),
  title: z.string().min(3).max(150),
  details: z.record(z.unknown()).default({}),
});

const reviewConfigRequestSchema = z.object({
  status: z.enum(["under_review", "approved", "rejected", "published"]),
  resolutionNote: z.string().max(500).optional(),
});

@ApiTags("Metadata Configuration Engine (Founder-Controlled)")
@ApiBearerAuth()
@Controller()
export class MetadataController {
  constructor(
    @Inject(MetadataService) private readonly metadataService: MetadataService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  @Get("modules")
  async listModules() {
    return this.metadataService.listModules();
  }

  @Get("modules/:key/schema")
  async getModuleSchema(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("key") moduleKey: string,
    @Query("locationId") locationId?: string,
    @Query("organizationId") queryOrgId?: string,
    @Query("includeArchived") includeArchived?: string,
    @Query("includeDrafts") includeDrafts?: string,
  ) {
    // Only founder platformAdmin can inspect another organization's schema or drafts directly
    const effectiveOrgId = principal.isPlatformAdmin && queryOrgId ? queryOrgId : principal.organizationId;
    return this.metadataService.getEffectiveSchema({
      moduleKey,
      organizationId: effectiveOrgId,
      locationId: locationId ?? null,
      role: principal.role,
      includeArchived: includeArchived === "true",
      includeDrafts: principal.isPlatformAdmin && includeDrafts === "true",
    });
  }

  @PlatformAdminOnly()
  @Post("fields")
  async createField(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createFieldDefinitionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.metadataService.createField(principal, parsed.data);
  }

  @PlatformAdminOnly()
  @Patch("fields/:id")
  async updateField(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateFieldDefinitionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.metadataService.updateField(principal, id, parsed.data);
  }

  @PlatformAdminOnly()
  @Post("config/:moduleKey/publish")
  async publishConfig(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("moduleKey") moduleKey: string,
    @Body() body: unknown,
  ) {
    const parsed = publishSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.metadataService.publishModuleConfig(
      principal,
      moduleKey,
      parsed.data.organizationId ?? null,
    );
  }

  @PlatformAdminOnly()
  @Post("config/:versionId/rollback")
  async rollbackConfig(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("versionId") versionId: string,
  ) {
    return this.metadataService.rollbackModuleConfig(principal, versionId);
  }

  @Get("config/:moduleKey/versions")
  async listVersions(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("moduleKey") moduleKey: string,
    @Query("organizationId") queryOrgId?: string,
  ) {
    const effectiveOrgId = principal.isPlatformAdmin && queryOrgId !== undefined
      ? (queryOrgId || null)
      : principal.organizationId;
    return this.metadataService.listConfigVersions(moduleKey, effectiveOrgId);
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.CONFIG_REQUEST_CREATE)
  @Post("config-requests")
  async submitConfigRequest(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createConfigRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.prisma.configurationRequest.create({
      data: {
        organizationId: principal.organizationId!,
        requestedByUserId: principal.userId,
        moduleKey: parsed.data.moduleKey,
        requestType: parsed.data.requestType,
        title: parsed.data.title,
        details: parsed.data.details as Prisma.InputJsonValue,
      },
    });
  }

  @Get("config-requests")
  async listConfigRequests(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    if (principal.isPlatformAdmin) {
      return this.prisma.configurationRequest.findMany({ orderBy: { createdAt: "desc" } });
    }
    if (!principal.organizationId) return [];
    return this.prisma.configurationRequest.findMany({
      where: { organizationId: principal.organizationId },
      orderBy: { createdAt: "desc" },
    });
  }

  @PlatformAdminOnly()
  @Patch("config-requests/:id")
  async reviewConfigRequest(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = reviewConfigRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const existing = await this.prisma.configurationRequest.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Configuration request not found" });
    }
    return this.prisma.configurationRequest.update({
      where: { id },
      data: {
        status: parsed.data.status,
        reviewedByUserId: principal.userId,
        resolutionNote: parsed.data.resolutionNote ?? null,
      },
    });
  }
}
