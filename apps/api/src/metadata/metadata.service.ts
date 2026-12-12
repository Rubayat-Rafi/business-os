import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  ERROR_CODES,
  type CreateFieldDefinitionInput,
  type EffectiveFieldDefinition,
  type OrgRole,
  type UpdateFieldDefinitionInput,
} from "@businessos/shared";
import type { ConfigScopeType, Prisma } from "@prisma/client";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { PrismaService } from "../prisma/prisma.service.js";

@Injectable()
export class MetadataService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async listModules() {
    return this.prisma.moduleDefinition.findMany({
      orderBy: { moduleKey: "asc" },
    });
  }

  /**
   * Resolves effective published fields for (moduleKey, organizationId, locationId, role).
   * Hierarchy: platform defaults -> organization overrides -> location overrides -> role overrides.
   * Security restrictions always win.
   */
  async getEffectiveSchema(params: {
    moduleKey: string;
    organizationId: string | null;
    locationId?: string | null;
    role: OrgRole | null;
    includeArchived?: boolean;
    includeDrafts?: boolean;
  }) {
    const mod = await this.prisma.moduleDefinition.findUnique({
      where: { moduleKey: params.moduleKey },
    });
    if (!mod) {
      throw new NotFoundException({
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: `Unknown module "${params.moduleKey}"`,
      });
    }

    const orClauses: Prisma.FieldDefinitionWhereInput[] = [
      { scopeType: "platform", organizationId: null },
    ];
    if (params.organizationId) {
      orClauses.push({ scopeType: "organization", organizationId: params.organizationId });
      if (params.locationId) {
        orClauses.push({
          scopeType: "location",
          organizationId: params.organizationId,
          locationId: params.locationId,
        });
      }
      if (params.role) {
        orClauses.push({
          scopeType: "role",
          organizationId: params.organizationId,
          targetRole: params.role,
        });
      }
    }

    const allowedStatuses = [
      "published",
      ...(params.includeDrafts ? ["draft"] : []),
      ...(params.includeArchived ? ["archived"] : []),
    ];

    const rawFields = await this.prisma.fieldDefinition.findMany({
      where: {
        moduleKey: params.moduleKey,
        OR: orClauses,
        status: { in: allowedStatuses as ("draft" | "published" | "archived")[] },
        ...(params.includeArchived ? {} : { isArchived: false }),
      },
      include: { fieldPermissions: true },
      orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    });

    const scopeWeight: Record<ConfigScopeType, number> = {
      platform: 1,
      organization: 2,
      location: 3,
      role: 4,
      user: 5,
    };

    const resolvedMap = new Map<string, EffectiveFieldDefinition>();
    const sorted = [...rawFields].sort((a, b) => scopeWeight[a.scopeType] - scopeWeight[b.scopeType]);

    for (const row of sorted) {
      const rolePerm = params.role
        ? row.fieldPermissions.find((fp) => fp.role === params.role)
        : undefined;

      const defaultCanEdit = params.role === "employee" || params.role === "reviewer_accountant" ? false : true;
      const perm = rolePerm
        ? {
            canView: rolePerm.canView,
            canEdit: rolePerm.canEdit,
            canExport: rolePerm.canExport,
            canAiAccess: rolePerm.canAiAccess,
          }
        : {
            canView: true,
            canEdit: defaultCanEdit,
            canExport: true,
            canAiAccess: false,
          };

      const prev = resolvedMap.get(row.stableFieldKey);
      // Security restrictions always win across override layers
      const mergedPerms = prev
        ? {
            canView: prev.permissions.canView && perm.canView,
            canEdit: prev.permissions.canEdit && perm.canEdit,
            canExport: prev.permissions.canExport && perm.canExport,
            canAiAccess: prev.permissions.canAiAccess && perm.canAiAccess,
          }
        : perm;

      resolvedMap.set(row.stableFieldKey, {
        id: row.id,
        stableFieldKey: row.stableFieldKey,
        moduleKey: row.moduleKey,
        scopeType: row.scopeType,
        organizationId: row.organizationId,
        locationId: row.locationId,
        targetRole: row.targetRole as OrgRole | null,
        label: row.label,
        fieldType: row.fieldType,
        required: row.required,
        defaultValue: row.defaultValue ?? null,
        validationRules: (row.validationRules ?? {}) as Record<string, unknown>,
        options: (row.options as Array<{ value: string; label: string }> | null) ?? null,
        displayOrder: row.displayOrder,
        isArchived: row.isArchived,
        version: row.version,
        permissions: mergedPerms,
      });
    }

    const latestPublished = await this.prisma.configurationVersion.findFirst({
      where: {
        moduleKey: params.moduleKey,
        organizationId: params.organizationId,
        status: "published",
      },
      orderBy: { version: "desc" },
    });

    const fields = Array.from(resolvedMap.values()).sort((a, b) => a.displayOrder - b.displayOrder);

    return {
      moduleKey: mod.moduleKey,
      moduleLabel: mod.label,
      activeConfigVersion: latestPublished?.version ?? 1,
      fields: fields.filter((f) => f.permissions.canView || params.includeDrafts),
    };
  }

  async createField(principal: AuthenticatedPrincipal, input: CreateFieldDefinitionInput) {
    const mod = await this.prisma.moduleDefinition.findUnique({
      where: { moduleKey: input.moduleKey },
    });
    if (!mod) {
      throw new NotFoundException({
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: `Unknown module "${input.moduleKey}"`,
      });
    }

    if (input.scopeType !== "platform" && !input.organizationId) {
      throw new BadRequestException("organizationId is required for organization, location, or role scoped fields");
    }

    const duplicate = await this.prisma.fieldDefinition.findFirst({
      where: {
        moduleKey: input.moduleKey,
        stableFieldKey: input.stableFieldKey,
        organizationId: input.scopeType === "platform" ? null : (input.organizationId ?? null),
        locationId: input.locationId ?? null,
        targetRole: input.targetRole ?? null,
      },
    });
    if (duplicate) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: `Field "${input.stableFieldKey}" already exists in this scope`,
      });
    }

    const created = await this.prisma.fieldDefinition.create({
      data: {
        stableFieldKey: input.stableFieldKey,
        moduleKey: input.moduleKey,
        scopeType: input.scopeType,
        organizationId: input.scopeType === "platform" ? null : (input.organizationId ?? null),
        locationId: input.locationId ?? null,
        targetRole: input.targetRole ?? null,
        label: input.label,
        fieldType: input.fieldType,
        required: input.required,
        defaultValue: (input.defaultValue ?? undefined) as Prisma.InputJsonValue | undefined,
        validationRules: (input.validationRules ?? {}) as Prisma.InputJsonValue,
        options: (input.options ?? undefined) as Prisma.InputJsonValue | undefined,
        displayOrder: input.displayOrder,
        status: "draft",
        version: 1,
        createdByUserId: principal.userId,
        fieldPermissions: input.permissions
          ? {
              create: input.permissions.map((p) => ({
                role: p.role,
                canView: p.canView,
                canEdit: p.canEdit,
                canExport: p.canExport,
                canAiAccess: p.canAiAccess,
              })),
            }
          : undefined,
      },
      include: { fieldPermissions: true },
    }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT_DUPLICATE_KEY, message: "A field with this key already exists in this scope" });
      }
      throw error;
    });

    await this.audit.record({
      organizationId: created.organizationId,
      actorUserId: principal.userId,
      action: "metadata.field.created",
      targetType: "field_definition",
      targetId: created.id,
      correlationId: principal.correlationId,
      metadata: { stableFieldKey: created.stableFieldKey, moduleKey: created.moduleKey },
    });

    return created;
  }

  async updateField(principal: AuthenticatedPrincipal, fieldId: string, input: UpdateFieldDefinitionInput) {
    const existing = await this.prisma.fieldDefinition.findUnique({
      where: { id: fieldId },
      include: { fieldPermissions: true },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Field definition not found" });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (input.permissions) {
        await tx.fieldPermission.deleteMany({ where: { fieldDefinitionId: existing.id } });
        for (const p of input.permissions) {
          await tx.fieldPermission.create({
            data: {
              fieldDefinitionId: existing.id,
              role: p.role,
              canView: p.canView,
              canEdit: p.canEdit,
              canExport: p.canExport,
              canAiAccess: p.canAiAccess,
            },
          });
        }
      }

      return tx.fieldDefinition.update({
        where: { id: existing.id },
        data: {
          label: input.label ?? existing.label,
          required: input.required ?? existing.required,
          defaultValue:
            input.defaultValue !== undefined
              ? (input.defaultValue as Prisma.InputJsonValue)
              : (existing.defaultValue as Prisma.InputJsonValue | undefined),
          validationRules:
            input.validationRules !== undefined
              ? (input.validationRules as Prisma.InputJsonValue)
              : (existing.validationRules as Prisma.InputJsonValue),
          options:
            input.options !== undefined
              ? (input.options as Prisma.InputJsonValue)
              : (existing.options as Prisma.InputJsonValue | undefined),
          displayOrder: input.displayOrder ?? existing.displayOrder,
          isArchived: input.isArchived ?? existing.isArchived,
          status: input.isArchived ? "archived" : existing.status,
          version: existing.version + 1,
        },
        include: { fieldPermissions: true },
      });
    });

    await this.audit.record({
      organizationId: updated.organizationId,
      actorUserId: principal.userId,
      action: input.isArchived ? "metadata.field.archived" : "metadata.field.updated",
      targetType: "field_definition",
      targetId: updated.id,
      correlationId: principal.correlationId,
      metadata: {
        stableFieldKey: updated.stableFieldKey,
        previousLabel: existing.label,
        newLabel: updated.label,
        isArchived: updated.isArchived,
      },
    });

    return updated;
  }

  async publishModuleConfig(principal: AuthenticatedPrincipal, moduleKey: string, organizationId: string | null) {
    const mod = await this.prisma.moduleDefinition.findUnique({ where: { moduleKey } });
    if (!mod) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: `Unknown module "${moduleKey}"` });
    }

    const publishedVersion = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ModuleDefinition" WHERE "moduleKey" = ${moduleKey} FOR UPDATE`;
      await tx.fieldDefinition.updateMany({
        where: {
          moduleKey,
          organizationId,
          status: "draft",
          isArchived: false,
        },
        data: {
          status: "published",
          publishedAt: new Date(),
        },
      });

      const currentFields = await tx.fieldDefinition.findMany({
        where: { moduleKey, organizationId },
        include: { fieldPermissions: true },
        orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
      });

      const lastVersion = await tx.configurationVersion.findFirst({
        where: { moduleKey, organizationId },
        orderBy: { version: "desc" },
      });
      const nextVersion = (lastVersion?.version ?? 0) + 1;

      const snapshot = {
        moduleKey,
        organizationId,
        fields: currentFields.map((f) => ({
          id: f.id,
          stableFieldKey: f.stableFieldKey,
          scopeType: f.scopeType,
          locationId: f.locationId,
          targetRole: f.targetRole,
          label: f.label,
          fieldType: f.fieldType,
          required: f.required,
          defaultValue: f.defaultValue,
          validationRules: f.validationRules,
          options: f.options,
          displayOrder: f.displayOrder,
          isArchived: f.isArchived,
          status: f.status,
          permissions: f.fieldPermissions.map((fp) => ({
            role: fp.role,
            canView: fp.canView,
            canEdit: fp.canEdit,
            canExport: fp.canExport,
            canAiAccess: fp.canAiAccess,
          })),
        })),
      };

      return tx.configurationVersion.create({
        data: {
          scopeType: organizationId ? "organization" : "platform",
          organizationId,
          moduleKey,
          version: nextVersion,
          status: "published",
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          diffSummary: { fieldCount: currentFields.length } as Prisma.InputJsonValue,
          createdByUserId: principal.userId,
          publishedByUserId: principal.userId,
          publishedAt: new Date(),
        },
      });
    });

    await this.audit.record({
      organizationId,
      actorUserId: principal.userId,
      action: "metadata.config.published",
      targetType: "configuration_version",
      targetId: publishedVersion.id,
      correlationId: principal.correlationId,
      metadata: { moduleKey, version: publishedVersion.version },
    });

    return publishedVersion;
  }

  async rollbackModuleConfig(principal: AuthenticatedPrincipal, versionId: string) {
    const target = await this.prisma.configurationVersion.findUnique({ where: { id: versionId } });
    if (!target) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Configuration version not found" });
    }

    const snapshot = target.snapshot as {
      moduleKey: string;
      organizationId: string | null;
      fields: Array<{
        id: string;
        stableFieldKey: string;
        scopeType: ConfigScopeType;
        locationId: string | null;
        targetRole: OrgRole | null;
        label: string;
        fieldType: string;
        required: boolean;
        defaultValue: unknown;
        validationRules: Record<string, unknown>;
        options: unknown;
        displayOrder: number;
        isArchived: boolean;
        status: string;
      }>;
    };

    const restoredVersion = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ModuleDefinition" WHERE "moduleKey" = ${target.moduleKey} FOR UPDATE`;
      const snapshotKeys = new Set(snapshot.fields.map((f) => f.stableFieldKey));
      const existingFields = await tx.fieldDefinition.findMany({
        where: { moduleKey: target.moduleKey, organizationId: target.organizationId },
      });

      // Archive fields added after the target snapshot without erasing historical record values
      for (const existing of existingFields) {
        if (!snapshotKeys.has(existing.stableFieldKey)) {
          await tx.fieldDefinition.update({
            where: { id: existing.id },
            data: { isArchived: true, status: "archived" },
          });
        }
      }

      // Restore labels, order, required flags, and active status from snapshot
      for (const snapField of snapshot.fields) {
        await tx.fieldDefinition.updateMany({
          where: {
            moduleKey: target.moduleKey,
            organizationId: target.organizationId,
            stableFieldKey: snapField.stableFieldKey,
          },
          data: {
            label: snapField.label,
            required: snapField.required,
            displayOrder: snapField.displayOrder,
            isArchived: snapField.isArchived,
            status: snapField.isArchived ? "archived" : "published",
            validationRules: snapField.validationRules as Prisma.InputJsonValue,
          },
        });
      }

      const lastVersion = await tx.configurationVersion.findFirst({
        where: { moduleKey: target.moduleKey, organizationId: target.organizationId },
        orderBy: { version: "desc" },
      });
      const nextVersion = (lastVersion?.version ?? 0) + 1;

      return tx.configurationVersion.create({
        data: {
          scopeType: target.scopeType,
          organizationId: target.organizationId,
          moduleKey: target.moduleKey,
          version: nextVersion,
          status: "published",
          snapshot: target.snapshot as Prisma.InputJsonValue,
          diffSummary: { rolledBackToVersion: target.version } as Prisma.InputJsonValue,
          createdByUserId: principal.userId,
          publishedByUserId: principal.userId,
          publishedAt: new Date(),
          rolledBackFromVersionId: target.id,
        },
      });
    });

    await this.audit.record({
      organizationId: target.organizationId,
      actorUserId: principal.userId,
      action: "metadata.config.rolled_back",
      targetType: "configuration_version",
      targetId: restoredVersion.id,
      correlationId: principal.correlationId,
      metadata: {
        moduleKey: target.moduleKey,
        restoredFromVersion: target.version,
        newVersion: restoredVersion.version,
      },
    });

    return restoredVersion;
  }

  async listConfigVersions(moduleKey: string, organizationId: string | null) {
    return this.prisma.configurationVersion.findMany({
      where: { moduleKey, organizationId },
      orderBy: { version: "desc" },
    });
  }
}
