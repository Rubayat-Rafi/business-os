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
import { filterReadableCustomFields, validateCustomFieldPayload } from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { MetadataService } from "../metadata/metadata.service.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createFuelDeliverySchema = z.object({
  locationId: z.string().uuid(),
  bolReference: z.string().min(2).max(80),
  deliveryTimestamp: z.string().datetime(),
  fuelGrade: z.string().min(2).max(40),
  quantityGallons: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
  quotedUnitPrice: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
  currency: z.string().length(3).default("USD"),
  customFields: z.record(z.unknown()).default({}),
});

const updateFuelDeliverySchema = z.object({
  customFields: z.record(z.unknown()),
});

@ApiTags("Fuel Deliveries (Metadata Slice)")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("fuel/deliveries")
export class FuelController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MetadataService) private readonly metadata: MetadataService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get()
  async listDeliveries(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    const rows = await this.prisma.fuelDelivery.findMany({
      where:
        principal.allowedLocationIds === "ALL"
          ? { organizationId: orgId }
          : { organizationId: orgId, locationId: { in: principal.allowedLocationIds } },
      orderBy: { deliveryTimestamp: "desc" },
    });

    const effective = await this.metadata.getEffectiveSchema({
      moduleKey: "fuel_delivery",
      organizationId: orgId,
      role: principal.role,
      includeArchived: true,
    });

    return rows.map((r) => ({
      ...r,
      quantityGallons: r.quantityGallons.toString(),
      quotedUnitPrice: r.quotedUnitPrice ? r.quotedUnitPrice.toString() : null,
      customFields: filterReadableCustomFields(
        effective.fields,
        r.customFields as Record<string, unknown>,
        "view",
      ),
    }));
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post()
  async createDelivery(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createFuelDeliverySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;

    const loc = await this.prisma.location.findFirst({
      where: { id: parsed.data.locationId, organizationId: orgId },
    });
    if (!loc) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "Location does not belong to your organization",
      });
    }
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(loc.id)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "User is not assigned to this location",
      });
    }

    const duplicate = await this.prisma.fuelDelivery.findUnique({
      where: { organizationId_bolReference: { organizationId: orgId, bolReference: parsed.data.bolReference } },
    });
    if (duplicate) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: `Fuel delivery BOL "${parsed.data.bolReference}" already exists in this organization`,
      });
    }

    const effective = await this.metadata.getEffectiveSchema({
      moduleKey: "fuel_delivery",
      organizationId: orgId,
      locationId: loc.id,
      role: principal.role,
    });

    const validation = validateCustomFieldPayload(effective.fields, parsed.data.customFields);
    if (!validation.valid) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_CUSTOM_FIELD_FAILED,
        message: "Custom field validation failed",
        errors: validation.errors,
      });
    }

    const created = await this.prisma.fuelDelivery.create({
      data: {
        organizationId: orgId,
        locationId: loc.id,
        bolReference: parsed.data.bolReference,
        deliveryTimestamp: new Date(parsed.data.deliveryTimestamp),
        fuelGrade: parsed.data.fuelGrade,
        quantityGallons: parsed.data.quantityGallons,
        quotedUnitPrice: parsed.data.quotedUnitPrice ?? null,
        currency: parsed.data.currency,
        customFields: validation.normalized as Prisma.InputJsonValue,
        configVersionUsed: effective.activeConfigVersion,
        createdByUserId: principal.userId,
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel_delivery.created",
      targetType: "fuel_delivery",
      targetId: created.id,
      correlationId: principal.correlationId,
      metadata: { bolReference: created.bolReference },
    });

    return {
      ...created,
      quantityGallons: created.quantityGallons.toString(),
      quotedUnitPrice: created.quotedUnitPrice ? created.quotedUnitPrice.toString() : null,
      customFields: filterReadableCustomFields(
        effective.fields,
        created.customFields as Record<string, unknown>,
        "view",
      ),
    };
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Patch(":id")
  async updateDeliveryCustomFields(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateFuelDeliverySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const existing = await this.prisma.fuelDelivery.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Fuel delivery not found" });
    }
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(existing.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const effective = await this.metadata.getEffectiveSchema({
      moduleKey: "fuel_delivery",
      organizationId: orgId,
      locationId: existing.locationId,
      role: principal.role,
    });

    const validation = validateCustomFieldPayload(
      effective.fields,
      parsed.data.customFields,
      (existing.customFields ?? {}) as Record<string, unknown>,
    );
    if (!validation.valid) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_CUSTOM_FIELD_FAILED,
        message: "Custom field validation failed",
        errors: validation.errors,
      });
    }

    const updated = await this.prisma.fuelDelivery.update({
      where: { id: existing.id },
      data: {
        customFields: validation.normalized as Prisma.InputJsonValue,
        configVersionUsed: effective.activeConfigVersion,
      },
    });

    return {
      ...updated,
      quantityGallons: updated.quantityGallons.toString(),
      quotedUnitPrice: updated.quotedUnitPrice ? updated.quotedUnitPrice.toString() : null,
      customFields: filterReadableCustomFields(
        effective.fields,
        updated.customFields as Record<string, unknown>,
        "view",
      ),
    };
  }
}
