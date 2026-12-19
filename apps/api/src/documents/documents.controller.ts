import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiTags } from "@nestjs/swagger";
import { filterReadableCustomFields, validateCustomFieldPayload } from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import type { Response } from "express";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, PublicRoute, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { MetadataService } from "../metadata/metadata.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { QueueService } from "../queue/queue.service.js";
import { LocalPrivateStorageService } from "../storage/local-storage.service.js";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "text/plain",
  "text/csv",
  "application/json",
]);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const uploadMetadataSchema = z.object({
  documentType: z.string().min(2).max(64).default("general_document"),
  title: z.string().min(1).max(200),
  issuer: z.string().max(120).optional(),
  referenceNumber: z.string().max(120).optional(),
  scopeType: z.enum(["organization", "locations"]).default("locations"),
  locationIds: z.array(z.string().uuid()).default([]),
  fileName: z.string().min(1).max(160).optional(),
  mimeType: z.string().min(3).max(100).optional(),
  contentBase64: z.string().optional(),
  customFields: z.record(z.unknown()).default({}),
});

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${formulaSafe.replace(/"/g, '""')}"`;
}

@ApiTags("Documents (Private Storage & Vault)")
@ApiBearerAuth()
@Controller("documents")
export class DocumentsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocalPrivateStorageService) private readonly storage: LocalPrivateStorageService,
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(MetadataService) private readonly metadata: MetadataService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @ApiConsumes("multipart/form-data", "application/json")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  @Post("upload")
  async uploadDocument(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    const orgId = principal.organizationId!;

    // Support both multipart form-data (JSON string fields) and direct JSON upload
    const normalizedBody: Record<string, unknown> = { ...body };
    if (typeof normalizedBody.locationIds === "string") {
      try {
        normalizedBody.locationIds = JSON.parse(normalizedBody.locationIds);
      } catch {
        normalizedBody.locationIds = [normalizedBody.locationIds];
      }
    }
    if (typeof normalizedBody.customFields === "string") {
      try {
        normalizedBody.customFields = JSON.parse(normalizedBody.customFields);
      } catch {
        throw new BadRequestException("customFields must be valid JSON");
      }
    }

    const parsed = uploadMetadataSchema.safeParse(normalizedBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }

    const bytes = file?.buffer
      ? file.buffer
      : parsed.data.contentBase64
        ? Buffer.from(parsed.data.contentBase64, "base64")
        : null;
    if (!bytes || bytes.byteLength === 0) {
      throw new BadRequestException("File upload or non-empty contentBase64 is required");
    }
    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new BadRequestException("File exceeds maximum allowed size (10MB)");
    }

    const mimeType = file?.mimetype ?? parsed.data.mimeType ?? "application/pdf";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new BadRequestException(`Unsupported MIME type: ${mimeType}`);
    }
    const fileName = file?.originalname ?? parsed.data.fileName ?? "document.pdf";

    // Validate location scope
    if (parsed.data.scopeType === "locations" && parsed.data.locationIds.length === 0) {
      throw new BadRequestException("locationIds are required when scopeType is 'locations'");
    }
    if (parsed.data.locationIds.length > 0) {
      const validLocs = await this.prisma.location.findMany({
        where: { organizationId: orgId, id: { in: parsed.data.locationIds } },
        select: { id: true },
      });
      if (validLocs.length !== parsed.data.locationIds.length) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
          message: "One or more locationIds do not belong to your organization",
        });
      }
      if (principal.allowedLocationIds !== "ALL") {
        const unauthorized = parsed.data.locationIds.some(
          (locId) => !principal.allowedLocationIds.includes(locId),
        );
        if (unauthorized) {
          throw new ForbiddenException({
            code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
            message: "You do not have access to one or more specified locations",
          });
        }
      }
    }

    // Validate customFields against effective schema for "document"
    const effective = await this.metadata.getEffectiveSchema({
      moduleKey: "document",
      organizationId: orgId,
      locationId: parsed.data.locationIds[0] ?? null,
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

    const docId = crypto.randomUUID();
    const stored = await this.storage.putObject({
      organizationId: orgId,
      documentId: docId,
      versionNumber: 1,
      fileName,
      bytes,
    });

    // Check tenant-scoped duplicate hash
    const duplicateVersion = await this.prisma.documentVersion.findFirst({
      where: { organizationId: orgId, sha256Hash: stored.sha256Hash },
    });
    if (duplicateVersion) {
      return {
        deduplicated: true,
        existingDocumentId: duplicateVersion.documentId,
        existingVersionId: duplicateVersion.id,
        sha256Hash: stored.sha256Hash,
      };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const doc = await tx.document.create({
        data: {
          id: docId,
          organizationId: orgId,
          uploadedByUserId: principal.userId,
          documentType: parsed.data.documentType,
          title: parsed.data.title,
          issuer: parsed.data.issuer ?? null,
          referenceNumber: parsed.data.referenceNumber ?? null,
          status: "draft",
          scopeType: parsed.data.scopeType,
          customFields: validation.normalized as Prisma.InputJsonValue,
          configVersionUsed: effective.activeConfigVersion,
        },
      });

      const version = await tx.documentVersion.create({
        data: {
          organizationId: orgId,
          documentId: doc.id,
          versionNumber: 1,
          storageKey: stored.storageKey,
          fileName,
          mimeType,
          sizeBytes: stored.sizeBytes,
          sha256Hash: stored.sha256Hash,
          sourceChannel: "manual_upload",
          createdByUserId: principal.userId,
        },
      });

      for (const locId of parsed.data.locationIds) {
        await tx.documentLocation.create({
          data: {
            organizationId: orgId,
            documentId: doc.id,
            locationId: locId,
          },
        });
      }

      await tx.outboxEvent.create({
        data: {
          organizationId: orgId,
          eventType: "document.uploaded",
          aggregateType: "document",
          aggregateId: doc.id,
          payload: { documentVersionId: version.id, sha256Hash: stored.sha256Hash },
        },
      });

      return { doc, version };
    });

    const queued = await this.queue.enqueueDocumentProcessing({
      organizationId: orgId,
      documentVersionId: result.version.id,
      jobType: "document.extract",
      idempotencyKey: `doc-extract-${result.version.id}`,
      payload: {
        documentId: result.doc.id,
        documentVersionId: result.version.id,
        fileName,
        mimeType,
        textContent: bytes.toString("utf8").replace(/[^\x20-\x7E\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 12000),
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "document.uploaded",
      targetType: "document",
      targetId: result.doc.id,
      correlationId: principal.correlationId,
      metadata: { versionId: result.version.id, sha256Hash: stored.sha256Hash, jobId: queued.jobId },
    });

    return {
      deduplicated: false,
      document: {
        ...result.doc,
        customFields: filterReadableCustomFields(
          effective.fields,
          result.doc.customFields as Record<string, unknown>,
          "view",
        ),
      },
      version: result.version,
      processingJobId: queued.jobId,
    };
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Patch(":id")
  async updateDocument(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      title: z.string().min(1).max(200).optional(),
      documentType: z.string().min(2).max(64).optional(),
      issuer: z.string().max(120).nullable().optional(),
      referenceNumber: z.string().max(120).nullable().optional(),
      dueDate: z.string().datetime().nullable().optional(),
      expiryDate: z.string().datetime().nullable().optional(),
      amount: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: { documentLocations: { select: { locationId: true } } },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Document not found" });
    }
    if (
      principal.allowedLocationIds !== "ALL" &&
      existing.scopeType === "locations" &&
      !existing.documentLocations.some((l) => principal.allowedLocationIds.includes(l.locationId))
    ) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const updated = await this.prisma.document.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.documentType !== undefined ? { documentType: parsed.data.documentType } : {}),
        ...(parsed.data.issuer !== undefined ? { issuer: parsed.data.issuer } : {}),
        ...(parsed.data.referenceNumber !== undefined ? { referenceNumber: parsed.data.referenceNumber } : {}),
        ...(parsed.data.dueDate !== undefined ? { dueDate: parsed.data.dueDate ? new Date(parsed.data.dueDate) : null } : {}),
        ...(parsed.data.expiryDate !== undefined ? { expiryDate: parsed.data.expiryDate ? new Date(parsed.data.expiryDate) : null } : {}),
        ...(parsed.data.amount !== undefined ? { amount: parsed.data.amount } : {}),
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "document.updated",
      targetType: "document",
      targetId: existing.id,
      correlationId: principal.correlationId,
      metadata: parsed.data as Record<string, unknown>,
    });

    return updated;
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get()
  async listDocuments(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "Location access denied",
      });
    }

    const scopeWhere: Prisma.DocumentWhereInput =
      principal.allowedLocationIds === "ALL"
        ? { organizationId: orgId }
        : {
            organizationId: orgId,
            OR: [
              { documentLocations: { some: { locationId: { in: principal.allowedLocationIds } } } },
              ...(principal.role === "regional_manager" || principal.role === "reviewer_accountant"
                ? [{ scopeType: "organization" as const }]
                : []),
            ],
          };

    const where: Prisma.DocumentWhereInput = locationId
      ? {
          AND: [
            scopeWhere,
            {
              OR: [
                { documentLocations: { some: { locationId } } },
                { scopeType: "organization" },
              ],
            },
          ],
        }
      : scopeWhere;

    const docs = await this.prisma.document.findMany({
      where,
      include: {
        versions: { orderBy: { versionNumber: "desc" }, take: 1 },
        documentLocations: { select: { locationId: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const effective = await this.metadata.getEffectiveSchema({
      moduleKey: "document",
      organizationId: orgId,
      role: principal.role,
      includeArchived: true,
    });

    return docs.map((d) => ({
      ...d,
      customFields: filterReadableCustomFields(
        effective.fields,
        d.customFields as Record<string, unknown>,
        "view",
      ),
    }));
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.DOCUMENT_EXPORT)
  @Get("export")
  async exportDocumentsCsv(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res() res: Response,
  ) {
    const orgId = principal.organizationId!;
    const docs = await this.prisma.document.findMany({
      where:
        principal.allowedLocationIds === "ALL"
          ? { organizationId: orgId }
          : {
              organizationId: orgId,
              documentLocations: { some: { locationId: { in: principal.allowedLocationIds } } },
            },
      orderBy: { createdAt: "desc" },
    });

    const effective = await this.metadata.getEffectiveSchema({
      moduleKey: "document",
      organizationId: orgId,
      role: principal.role,
      includeArchived: true,
    });

    const exportableFields = effective.fields.filter(
      (f) => f.permissions.canView && f.permissions.canExport,
    );

    const headers = ["id", "documentType", "title", "status", ...exportableFields.map((f) => f.stableFieldKey)];
    const lines = [headers.map(sanitizeCsvCell).join(",")];

    for (const d of docs) {
      const filteredCustom = filterReadableCustomFields(
        effective.fields,
        d.customFields as Record<string, unknown>,
        "export",
      );
      const row = [
        d.id,
        d.documentType,
        d.title,
        d.status,
        ...exportableFields.map((f) => filteredCustom[f.stableFieldKey] ?? ""),
      ];
      lines.push(row.map(sanitizeCsvCell).join(","));
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="documents-export.csv"');
    res.send(lines.join("\n"));
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get(":id/download-url")
  async getDownloadUrl(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const doc = await this.verifyDocumentAccess(principal, id);
    const version = doc.versions[0];
    if (!version) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "No document version found" });
    }
    const token = this.storage.createSignedDownloadToken({
      organizationId: principal.organizationId!,
      documentId: doc.id,
      versionId: version.id,
      storageKey: version.storageKey,
      userId: principal.userId,
    });

    await this.audit.record({
      organizationId: principal.organizationId!,
      actorUserId: principal.userId,
      action: "document.download_url_issued",
      targetType: "document_version",
      targetId: version.id,
      correlationId: principal.correlationId,
      metadata: { activeSupportGrantId: principal.activeSupportGrantId },
    });

    return {
      downloadUrl: `/api/v1/documents/${doc.id}/download?token=${encodeURIComponent(token)}`,
      inlinePreviewUrl: `/api/v1/documents/${doc.id}/download?token=${encodeURIComponent(token)}&inline=1`,
      mimeType: version.mimeType,
      fileName: version.fileName,
      expiresInSeconds: 120,
    };
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @ApiConsumes("multipart/form-data", "application/json")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  @Post(":id/versions")
  async addDocumentVersion(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { fileName?: string; mimeType?: string; contentBase64?: string },
  ) {
    const doc = await this.verifyDocumentAccess(principal, id);
    const bytes = file?.buffer
      ? file.buffer
      : body?.contentBase64
        ? Buffer.from(body.contentBase64, "base64")
        : null;
    if (!bytes || bytes.byteLength === 0) {
      throw new BadRequestException("File upload or contentBase64 is required");
    }
    const mimeType = file?.mimetype ?? body?.mimeType ?? "application/pdf";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new BadRequestException(`Unsupported MIME type: ${mimeType}`);
    }
    const fileName = file?.originalname ?? body?.fileName ?? "renewal.pdf";
    const nextVersionNumber = (doc.versions[0]?.versionNumber ?? 0) + 1;
    const stored = await this.storage.putObject({
      organizationId: principal.organizationId!,
      documentId: doc.id,
      versionNumber: nextVersionNumber,
      fileName,
      bytes,
    });

    const version = await this.prisma.documentVersion.create({
      data: {
        organizationId: principal.organizationId!,
        documentId: doc.id,
        versionNumber: nextVersionNumber,
        storageKey: stored.storageKey,
        fileName,
        mimeType,
        sizeBytes: stored.sizeBytes,
        sha256Hash: stored.sha256Hash,
        sourceChannel: "manual_upload",
        createdByUserId: principal.userId,
      },
    });
    return { documentId: doc.id, version };
  }

  @PublicRoute()
  @Get(":id/download")
  async downloadDocument(
    @Param("id") id: string,
    @Query("token") token: string | undefined,
    @Query("inline") inline: string | undefined,
    @Res() res: Response,
  ) {
    if (!token) {
      throw new ForbiddenException({
        code: ERROR_CODES.AUTH_TOKEN_MISSING,
        message: "Signed private download token is required",
      });
    }
    const claims = this.storage.verifySignedDownloadToken(token);
    if (!claims || claims.documentId !== id) {
      throw new ForbiddenException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: "Invalid or expired download token",
      });
    }

    const version = await this.prisma.documentVersion.findFirst({
      where: {
        id: claims.versionId,
        documentId: claims.documentId,
        organizationId: claims.organizationId,
      },
    });
    if (!version) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Document version not found" });
    }

    const bytes = await this.storage.getObject(version.storageKey);
    const disposition = inline === "1" ? "inline" : "attachment";
    res.setHeader("Content-Type", version.mimeType);
    res.setHeader("Content-Disposition", `${disposition}; filename="${version.fileName.replace(/"/g, "")}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(bytes);
  }

  private async verifyDocumentAccess(principal: AuthenticatedPrincipal, documentId: string) {
    const orgId = principal.organizationId!;
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId: orgId },
      include: {
        versions: { orderBy: { versionNumber: "desc" }, take: 1 },
        documentLocations: true,
      },
    });
    if (!doc) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Document not found" });
    }
    if (principal.allowedLocationIds !== "ALL") {
      const allowedSet = new Set(principal.allowedLocationIds);
      const hasLocationMatch = doc.documentLocations.some((dl) => allowedSet.has(dl.locationId));
      if (!hasLocationMatch) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
          message: "Access denied to this location's document",
        });
      }
    }
    return doc;
  }
}
