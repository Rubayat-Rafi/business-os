import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  countUploadPages,
  extractOcrStructuredData,
  groupOpenAIPages,
  openAIConfigured,
  prepareUpload,
  readDocument,
  readWithOpenAI,
  resolvePythonOcrConfig,
  supportsOpenAI,
  type DocumentReading,
  type OcrColumnRow,
  type OcrDetectedTable,
  type OcrStructuredExtraction,
} from "@businessos/integrations";
import { ERROR_CODES, PERMISSIONS, roleHasPermission } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import type { Response } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { dateOnlyToInstant, FuelFlowService } from "../fuel/fuel-flow.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { buildBarcodeCandidates, normalizeUpc } from "../inventory/upc-lookup.js";
import { LocalPrivateStorageService } from "../storage/local-storage.service.js";

const MAX_FILE_BYTES = 15 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  heic: "image/heic",
  heif: "image/heif",
  txt: "text/plain",
  csv: "text/csv",
};

function resolveMimeType(fileName: string, declared: string): string {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (declared && declared !== "application/octet-stream") return declared;
  return MIME_BY_EXTENSION[ext] ?? declared ?? "application/octet-stream";
}

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function parseDecimalStr(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const neg = /^\((.*)\)$/.exec(cleaned);
  const val = neg ? `-${neg[1]}` : cleaned;
  return /^-?\d+(?:\.\d{1,4})?$/.test(val) && Number.isFinite(Number(val)) ? Number(val).toFixed(4) : null;
}

const lineItemSchema = z.object({
  code: z.string().max(120).default(""),
  upc: z.string().max(60).optional().default(""),
  description: z.string().max(500).default(""),
  quantity: z.string().max(40).default(""),
  unit: z.string().max(40).default(""),
  size: z.string().max(40).default(""),
  casePackSize: z.string().max(32).optional().default(""),
  unitPrice: z.string().max(40).default(""),
  discount: z.string().max(40).default(""),
  amount: z.string().max(40).default(""),
  bottleCost: z.string().max(40).optional().default(""),
  fuelGrade: z.string().max(60).default(""),
  page: z.number().int().positive().default(1),
  evidence: z.string().max(800).default(""),
});

const fieldSchema = z.object({
  key: z.string().min(1).max(120),
  label: z.string().min(1).max(160),
  value: z.string().max(500),
  type: z.enum(["text", "number", "money", "date", "gallons"]).default("text"),
  evidence: z.string().max(800).optional(),
});

const tableSchema = z.object({
  page: z.number().int().positive().default(1),
  title: z.string().max(240).default("Extracted table"),
  headers: z.array(z.string().max(200)),
  rows: z.array(z.array(z.string().max(500))),
});

const scanSchema = z.object({
  fileName: z.string().min(1).max(160),
  mimeType: z.string().min(3).max(100).default("application/pdf"),
  contentBase64: z.string().min(1),
  locationId: z.string().uuid().optional().nullable(),
  scanMode: z.enum(["hybrid", "rapidocr", "openai"]).default("hybrid"),
});

const patchSchema = z.object({
  locationId: z.string().uuid().nullable().optional(),
  documentKind: z
    .enum(["inventory_receipt", "fuel_delivery", "fuel_invoice", "utility_bill", "license", "insurance_permit", "general_document"])
    .optional(),
  vendor: z.string().max(240).nullable().optional(),
  referenceNumber: z.string().max(160).nullable().optional(),
  documentDate: z.string().max(40).nullable().optional(),
  dueDate: z.string().max(40).nullable().optional(),
  subtotal: z.string().max(40).nullable().optional(),
  tax: z.string().max(40).nullable().optional(),
  total: z.string().max(40).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  extractedFields: z.array(fieldSchema).optional(),
  lineItems: z.array(lineItemSchema).optional(),
  detectedTables: z.array(tableSchema).optional(),
});

const approveSchema = z.object({
  destination: z.enum(["ocr_records", "vault", "fuel_delivery", "fuel_invoice", "inventory_receipt"]),
  locationId: z.string().uuid().nullable().optional(),
  createObligation: z.boolean().default(false),
  autoCreateProducts: z.boolean().default(false),
  finalData: patchSchema.optional(),
});

const bulkApproveSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
  destination: z.enum(["ocr_records", "vault"]).default("ocr_records"),
  locationId: z.string().uuid().nullable().optional(),
});

const DOCUMENT_CATEGORIES = new Set(["utility_bill", "license", "insurance_permit", "general_document"]);
const OBLIGATION_TYPE: Record<string, "utility_bill" | "license_renewal" | "insurance" | "other"> = {
  utility_bill: "utility_bill",
  license: "license_renewal",
  insurance_permit: "insurance",
};

@ApiTags("OCR Scanner & Detailed Records")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("ocr-records")
export class OcrRecordsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocalPrivateStorageService) private readonly storage: LocalPrivateStorageService,
    @Inject(FuelFlowService) private readonly fuelFlow: FuelFlowService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private timer: ReturnType<typeof setInterval> | undefined;
  private processing = false;

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.processQueued().catch(() => undefined);
    }, 1500);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private scopeWhere(principal: AuthenticatedPrincipal, locationId?: string): Prisma.OcrRecordWhereInput {
    const orgId = principal.organizationId!;
    if (locationId) {
      if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Store access denied" });
      }
      return { organizationId: orgId, locationId };
    }
    if (principal.allowedLocationIds === "ALL") return { organizationId: orgId };
    return {
      organizationId: orgId,
      OR: [{ locationId: null }, { locationId: { in: principal.allowedLocationIds } }],
    };
  }

  private async verifyLocationAccess(principal: AuthenticatedPrincipal, locationId: string) {
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Store access denied" });
    }
    const loc = await this.prisma.location.findFirst({
      where: { id: locationId, organizationId: principal.organizationId! },
    });
    if (!loc) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Store not found" });
    return loc;
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get("reader")
  readerConfig() {
    const pyCfg = resolvePythonOcrConfig();
    return {
      openAIConfigured: openAIConfigured(),
      model: process.env.DOCUMENT_EXTRACTION_MODEL?.trim() || "gpt-5.4-mini",
      pythonOcrAvailable: Boolean(pyCfg.pythonPath && pyCfg.scriptPath),
      ocrMode: pyCfg.mode,
    };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get()
  async listRecords(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
    @Query("status") status?: string,
    @Query("search") search?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    const trimmedSearch = search?.trim();
    const validFrom = from && /^\d{4}-\d{2}-\d{2}$/.test(from.trim()) ? from.trim() : null;
    const validTo = to && /^\d{4}-\d{2}-\d{2}$/.test(to.trim()) ? to.trim() : null;
    const fromDate = validFrom ? new Date(`${validFrom}T00:00:00.000Z`) : null;
    const toDate = validTo ? new Date(`${validTo}T23:59:59.999Z`) : null;

    const andConditions: Prisma.OcrRecordWhereInput[] = [this.scopeWhere(principal, locationId || undefined)];
    if (status) andConditions.push({ status });
    if (trimmedSearch) {
      andConditions.push({
        OR: [
          { fileName: { contains: trimmedSearch, mode: "insensitive" } },
          { vendor: { contains: trimmedSearch, mode: "insensitive" } },
          { referenceNumber: { contains: trimmedSearch, mode: "insensitive" } },
          { rawText: { contains: trimmedSearch, mode: "insensitive" } },
        ],
      });
    }
    if (validFrom || validTo) {
      andConditions.push({
        OR: [
          {
            documentDate: {
              ...(validFrom ? { gte: validFrom } : {}),
              ...(validTo ? { lte: validTo } : {}),
            },
          },
          {
            documentDate: null,
            createdAt: {
              ...(fromDate && !Number.isNaN(fromDate.getTime()) ? { gte: fromDate } : {}),
              ...(toDate && !Number.isNaN(toDate.getTime()) ? { lte: toDate } : {}),
            },
          },
        ],
      });
    }

    const where: Prisma.OcrRecordWhereInput = { AND: andConditions };

    return this.prisma.ocrRecord.findMany({
      where,
      select: {
        id: true,
        locationId: true,
        documentId: true,
        documentVersionId: true,
        fileName: true,
        mimeType: true,
        status: true,
        documentKind: true,
        saveDestination: true,
        postedTargetType: true,
        postedTargetId: true,
        readMethod: true,
        ocrConfidence: true,
        pageCount: true,
        vendor: true,
        referenceNumber: true,
        documentDate: true,
        dueDate: true,
        subtotal: true,
        tax: true,
        total: true,
        extractedFields: true,
        lineItems: true,
        detectedTables: true,
        warnings: true,
        notes: true,
        wasEdited: true,
        approvedAt: true,
        createdAt: true,
        updatedAt: true,
        location: { select: { id: true, code: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_EXPORT)
  @Get("export")
  async exportCsv(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res() res: Response,
    @Query("locationId") locationId?: string,
  ) {
    const records = await this.prisma.ocrRecord.findMany({
      where: this.scopeWhere(principal, locationId || undefined),
      include: { location: { select: { code: true, name: true } } },
      orderBy: { createdAt: "desc" },
    });

    const headers = [
      "id",
      "fileName",
      "store",
      "status",
      "saveDestination",
      "documentKind",
      "vendor",
      "referenceNumber",
      "documentDate",
      "dueDate",
      "subtotal",
      "tax",
      "total",
      "lineItemsCount",
      "tablesCount",
      "readMethod",
      "ocrConfidence",
      "pageCount",
      "wasEdited",
      "notes",
      "createdAt",
    ];
    const lines = [headers.map(sanitizeCsvCell).join(",")];
    for (const r of records) {
      const items = Array.isArray(r.lineItems) ? r.lineItems : [];
      const tables = Array.isArray(r.detectedTables) ? r.detectedTables : [];
      lines.push(
        [
          r.id,
          r.fileName,
          r.location ? `${r.location.code} ${r.location.name}` : "",
          r.status,
          r.saveDestination ?? "",
          r.documentKind,
          r.vendor ?? "",
          r.referenceNumber ?? "",
          r.documentDate ?? "",
          r.dueDate ?? "",
          r.subtotal?.toString() ?? "",
          r.tax?.toString() ?? "",
          r.total?.toString() ?? "",
          items.length,
          tables.length,
          r.readMethod,
          r.ocrConfidence ?? "",
          r.pageCount,
          r.wasEdited,
          r.notes ?? "",
          r.createdAt.toISOString(),
        ]
          .map(sanitizeCsvCell)
          .join(","),
      );
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="ocr-records-export.csv"');
    res.send(lines.join("\n"));
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get("jobs/:jobId")
  async getScanJob(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("jobId") jobId: string) {
    const job = await this.prisma.processingJob.findFirst({
      where: { id: jobId, organizationId: principal.organizationId!, jobType: "ocr_scan_queue" },
    });
    const payload = job?.payload as { userId?: string; fileName?: string } | undefined;
    if (!job || payload?.userId !== principal.userId) {
      throw new ForbiddenException("Scan job not accessible");
    }
    return { status: job.status, fileName: payload?.fileName ?? "", result: job.result, error: job.lastError };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post("bulk-approve")
  async bulkApprove(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = bulkApproveSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { ids, destination, locationId } = parsed.data;
    const orgId = principal.organizationId!;

    if (locationId) await this.verifyLocationAccess(principal, locationId);
    if (destination === "vault" && !locationId) {
      throw new BadRequestException("Choose a store before saving selected records to Bills & Renewals");
    }

    const candidates = await this.prisma.ocrRecord.findMany({
      where: { id: { in: ids }, status: "pending_review", ...this.scopeWhere(principal) },
    });

    let approvedCount = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const rec of candidates) {
        const effLocation = locationId ?? rec.locationId;
        if (destination === "vault" && !effLocation) continue;
        let postedType = "ocr_record";
        let postedId = rec.id;

        if (rec.documentId) {
          await tx.document.update({
            where: { id: rec.documentId },
            data: { status: "verified" },
          });
          if (effLocation) {
            await tx.documentLocation.upsert({
              where: { documentId_locationId: { documentId: rec.documentId, locationId: effLocation } },
              create: { organizationId: orgId, documentId: rec.documentId, locationId: effLocation },
              update: {},
            });
          }
          if (destination === "vault") {
            postedType = "document";
            postedId = rec.documentId;
          }
        }

        await tx.ocrRecord.update({
          where: { id: rec.id },
          data: {
            locationId: effLocation ?? null,
            status: "approved",
            saveDestination: destination,
            postedTargetType: postedType,
            postedTargetId: postedId,
            reviewedByUserId: principal.userId,
            approvedAt: new Date(),
          },
        });
        approvedCount += 1;
      }
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "ocr_record.bulk_approved",
      targetType: "ocr_record",
      targetId: candidates[0]?.id ?? orgId,
      correlationId: principal.correlationId,
      metadata: { count: approvedCount, destination },
    });

    return { approvedCount };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get(":id")
  async getRecord(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const record = await this.prisma.ocrRecord.findFirst({
      where: { id, ...this.scopeWhere(principal) },
      include: { location: { select: { id: true, code: true, name: true } } },
    });
    if (!record) throw new NotFoundException("OCR record not found");

    let suggestedDestination: string | null = null;
    let suggestedLocationId: string | null = null;
    if (record.vendor?.trim()) {
      const prior = await this.prisma.ocrRecord.findFirst({
        where: {
          organizationId: principal.organizationId!,
          status: "approved",
          saveDestination: { not: null },
          vendor: { equals: record.vendor.trim(), mode: "insensitive" },
          id: { not: record.id },
        },
        orderBy: { approvedAt: "desc" },
        select: { saveDestination: true, locationId: true },
      });
      if (prior) {
        suggestedDestination = prior.saveDestination;
        suggestedLocationId = prior.locationId;
      }
    }

    return { ...record, suggestedDestination, suggestedLocationId };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post("scan")
  async scanUpload(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = scanSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    const rawBytes = Buffer.from(parsed.data.contentBase64, "base64");
    if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_FILE_BYTES) {
      throw new BadRequestException("Upload must be between 1 byte and 15 MB");
    }

    const locationId = parsed.data.locationId ?? null;
    if (locationId) await this.verifyLocationAccess(principal, locationId);

    const upload = await prepareUpload({
      bytes: rawBytes,
      mimeType: resolveMimeType(parsed.data.fileName, parsed.data.mimeType),
      fileName: parsed.data.fileName,
    });
    const bytes = Buffer.from(upload.bytes);
    const docId = crypto.randomUUID();
    const stored = await this.storage.putObject({
      organizationId: orgId,
      documentId: docId,
      versionNumber: 1,
      fileName: upload.fileName,
      bytes,
    });

    const job = await this.prisma.processingJob.create({
      data: {
        organizationId: orgId,
        jobType: "ocr_scan_queue",
        status: "queued",
        maxAttempts: 1,
        idempotencyKey: `ocr:${crypto.randomUUID()}`,
        payload: {
          userId: principal.userId,
          correlationId: principal.correlationId,
          locationId,
          scanMode: parsed.data.scanMode,
          docId,
          fileName: upload.fileName,
          mimeType: upload.mimeType,
          storageKey: stored.storageKey,
          sizeBytes: stored.sizeBytes,
          sha256Hash: stored.sha256Hash,
        } as unknown as Prisma.InputJsonValue,
      },
    });

    setImmediate(() => {
      void this.processQueued().catch(() => undefined);
    });

    return { jobId: job.id, status: job.status, fileName: upload.fileName, message: "File saved. Reading scan columns..." };
  }

  private async processQueued() {
    if (this.processing) return;
    this.processing = true;
    try {
      await this.prisma.processingJob.updateMany({
        where: { jobType: "ocr_scan_queue", status: "extracting", startedAt: { lt: new Date(Date.now() - 30 * 60000) } },
        data: { status: "failed", lastError: "Scan timed out. Upload again to retry." },
      });
      const job = await this.prisma.processingJob.findFirst({
        where: { jobType: "ocr_scan_queue", status: "queued" },
        orderBy: { createdAt: "asc" },
      });
      if (!job) return;
      const claim = await this.prisma.processingJob.updateMany({
        where: { id: job.id, status: "queued" },
        data: { status: "extracting", startedAt: new Date(), attemptCount: { increment: 1 } },
      });
      if (!claim.count) return;

      try {
        const p = job.payload as {
          userId: string;
          correlationId?: string;
          locationId: string | null;
          scanMode?: "hybrid" | "rapidocr" | "openai";
          docId: string;
          fileName: string;
          mimeType: string;
          storageKey: string;
          sizeBytes: number;
          sha256Hash: string;
        };

        const bytes = await this.storage.getObject(p.storageKey);
        let reading: DocumentReading;
        let structured: OcrStructuredExtraction;

        if (p.scanMode === "openai") {
          let fallback = "";
          let ai: Awaited<ReturnType<typeof readWithOpenAI>> | undefined;
          if (!openAIConfigured()) {
            fallback = "ChatGPT API key (OPENAI_API_KEY) is not configured on the server.";
          } else if (!supportsOpenAI(p.mimeType)) {
            fallback = "ChatGPT Vision requires a PDF, JPEG, PNG, or WebP upload.";
          } else {
            const pages = await countUploadPages(bytes, p.mimeType).catch(() => 0);
            const cap = Math.max(1, Math.min(100, Number(process.env.DOCUMENT_EXTRACTION_MAX_PAGES) || 40));
            if (!pages || pages > cap) {
              fallback = `File exceeds the OpenAI page limit (${cap} pages max).`;
            } else {
              const dailyCap = Math.max(1, Number(process.env.DOCUMENT_EXTRACTION_DAILY_PAGE_LIMIT) || 500);
              const reservedOk = await this.prisma.$transaction(async (tx) => {
                await tx.$queryRaw`SELECT id FROM "Organization" WHERE id=${job.organizationId}::uuid FOR UPDATE`;
                const reservations = await tx.processingJob.findMany({
                  where: {
                    organizationId: job.organizationId,
                    jobType: "expense_page_reservation",
                    createdAt: { gte: new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z") },
                  },
                });
                const used = reservations.reduce((n, r) => n + Number((r.payload as { pages?: number }).pages ?? 0), 0);
                if (used + pages > dailyCap) return false;
                await tx.processingJob.create({
                  data: {
                    organizationId: job.organizationId,
                    jobType: "expense_page_reservation",
                    status: "received",
                    maxAttempts: 1,
                    idempotencyKey: crypto.randomUUID(),
                    payload: { pages },
                  },
                });
                return true;
              });
              if (!reservedOk) {
                fallback = "Daily ChatGPT document page limit reached.";
              } else {
                try {
                  ai = await readWithOpenAI(bytes, p.mimeType, pages);
                  if (ai.usage) {
                    await this.prisma.modelUsage.create({
                      data: {
                        organizationId: job.organizationId,
                        providerName: ai.usage.provider,
                        modelName: ai.usage.model,
                        operation: "ocr_scan",
                        inputTokens: ai.usage.inputTokens,
                        outputTokens: ai.usage.outputTokens,
                        latencyMs: ai.usage.latencyMs,
                        isMock: ai.usage.isMock,
                      },
                    });
                  }
                  if (!ai.pages) fallback = "ChatGPT returned an incomplete extraction.";
                } catch {
                  fallback = "ChatGPT request failed (check OPENAI_API_KEY or network).";
                }
              }
            }
          }

          if (ai?.pages) {
            const pageReadings = ai.pages.map((pg) => ({
              page: pg.page,
              method: "openai" as const,
              confidence: null,
              text: [...pg.fields, ...pg.lineItems].map((v) => v.evidence).join("\n"),
            }));
            reading = {
              method: "openai",
              text: pageReadings.map((pg) => pg.text).join("\f"),
              pages: pageReadings.length,
              ocrConfidence: null,
              warnings: [],
              pageReadings,
            };
            const groups = groupOpenAIPages(ai.pages);
            const allFields = groups.flatMap((g) => g.fields);
            const pick = (...keys: string[]) => allFields.find((f) => keys.includes(f.key) && f.value)?.value ?? "";
            const primaryKind = groups[0]?.kind ?? "other";
            const docKind: OcrStructuredExtraction["documentKind"] =
              primaryKind === "fuel_delivery" || primaryKind === "fuel_invoice" || primaryKind === "inventory_receipt" || primaryKind === "license"
                ? primaryKind
                : primaryKind === "bill"
                  ? /\b(insurance|policy|premium)\b/i.test(reading.text)
                    ? "insurance_permit"
                    : "utility_bill"
                  : "general_document";
            const mappedLines: OcrColumnRow[] = groups.flatMap((g) =>
              g.lineItems.map((it) => ({
                code: it.productCode ?? "",
                description: it.description,
                quantity: it.quantity ?? "",
                unit: it.unit ?? "",
                size: "",
                unitPrice: it.unitPrice ?? "",
                discount: "",
                amount: it.amount ?? "",
                fuelGrade: it.fuelGrade ?? "",
                page: g.pages[0] ?? 1,
                evidence: it.evidence,
              })),
            );
            structured = {
              documentKind: docKind,
              vendor: pick("vendor"),
              referenceNumber: pick("invoiceNumber", "bolReference", "poNumber", "licenseNumber", "accountNumber"),
              documentDate: pick("documentDate", "invoiceDate", "deliveryDate", "loadDate", "issueDate"),
              dueDate: pick("dueDate", "expiryDate"),
              subtotal: pick("subtotal"),
              tax: pick("tax"),
              total: pick("total"),
              fields: allFields,
              lineItems: mappedLines,
              detectedTables:
                mappedLines.length > 0
                  ? [
                      {
                        page: 1,
                        title: "ChatGPT Extracted Line Items",
                        headers: ["Code", "Description", "Qty", "Unit", "Rate", "Amount", "Fuel Grade"],
                        rows: mappedLines.map((l) => [l.code, l.description, l.quantity, l.unit, l.unitPrice, l.amount, l.fuelGrade]),
                      },
                    ]
                  : [],
            };
          } else {
            reading = await readDocument({
              bytes,
              mimeType: p.mimeType,
              fileName: p.fileName,
              ocrMode: "hybrid",
            });
            if (fallback) reading.warnings.unshift(`${fallback} Fell back to Local Hybrid OCR.`);
            structured = extractOcrStructuredData(reading);
          }
        } else {
          reading = await readDocument({
            bytes,
            mimeType: p.mimeType,
            fileName: p.fileName,
            ocrMode: p.scanMode ?? "hybrid",
          });
          structured = extractOcrStructuredData(reading);
        }

        const created = await this.prisma.$transaction(async (tx) => {
          const doc = await tx.document.create({
            data: {
              id: p.docId,
              organizationId: job.organizationId,
              uploadedByUserId: p.userId,
              documentType: DOCUMENT_CATEGORIES.has(structured.documentKind) ? structured.documentKind : "general_document",
              title: p.fileName,
              issuer: structured.vendor ? structured.vendor.slice(0, 160) : null,
              referenceNumber: structured.referenceNumber ? structured.referenceNumber.slice(0, 120) : null,
              amount: parseDecimalStr(structured.total),
              status: "draft",
              scopeType: p.locationId ? "locations" : "organization",
              details: {
                readMethod: reading.method,
                ocrConfidence: reading.ocrConfidence,
                pages: reading.pages,
                fields: structured.fields,
                lineItems: structured.lineItems,
                detectedTables: structured.detectedTables,
              } as unknown as Prisma.InputJsonValue,
            },
          });

          if (p.locationId) {
            await tx.documentLocation.create({
              data: { organizationId: job.organizationId, documentId: doc.id, locationId: p.locationId },
            });
          }

          const version = await tx.documentVersion.create({
            data: {
              organizationId: job.organizationId,
              documentId: doc.id,
              versionNumber: 1,
              storageKey: p.storageKey,
              fileName: p.fileName,
              mimeType: p.mimeType,
              sizeBytes: p.sizeBytes,
              sha256Hash: p.sha256Hash,
              sourceChannel: "manual_upload",
              createdByUserId: p.userId,
            },
          });

          return tx.ocrRecord.create({
            data: {
              organizationId: job.organizationId,
              locationId: p.locationId,
              documentId: doc.id,
              documentVersionId: version.id,
              createdByUserId: p.userId,
              fileName: p.fileName,
              mimeType: p.mimeType,
              status: "pending_review",
              documentKind: structured.documentKind,
              readMethod: reading.method,
              ocrConfidence: reading.ocrConfidence,
              pageCount: reading.pages,
              vendor: structured.vendor || null,
              referenceNumber: structured.referenceNumber || null,
              documentDate: structured.documentDate || null,
              dueDate: structured.dueDate || null,
              subtotal: parseDecimalStr(structured.subtotal),
              tax: parseDecimalStr(structured.tax),
              total: parseDecimalStr(structured.total),
              extractedFields: structured.fields as unknown as Prisma.InputJsonValue,
              lineItems: structured.lineItems as unknown as Prisma.InputJsonValue,
              detectedTables: structured.detectedTables as unknown as Prisma.InputJsonValue,
              pageReadings: (reading.pageReadings ?? []) as unknown as Prisma.InputJsonValue,
              rawText: reading.text,
              warnings: reading.warnings as unknown as Prisma.InputJsonValue,
            },
            include: { location: { select: { id: true, code: true, name: true } } },
          });
        });

        await this.audit.record({
          organizationId: job.organizationId,
          actorUserId: p.userId,
          action: "ocr_record.scanned",
          targetType: "ocr_record",
          targetId: created.id,
          correlationId: p.correlationId,
          metadata: {
            fileName: p.fileName,
            readMethod: reading.method,
            pages: reading.pages,
            lineItems: structured.lineItems.length,
            tables: structured.detectedTables.length,
          },
        });

        await this.prisma.processingJob.update({
          where: { id: job.id },
          data: {
            documentVersionId: created.documentVersionId,
            status: "needs_review",
            completedAt: new Date(),
            result: { recordId: created.id } as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (err) {
        await this.prisma.processingJob.update({
          where: { id: job.id },
          data: {
            status: "failed",
            lastError: err instanceof Error ? err.message : "OCR scan failed",
          },
        });
      }
    } finally {
      this.processing = false;
    }
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Patch(":id")
  async updateRecord(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const existing = await this.prisma.ocrRecord.findFirst({ where: { id, ...this.scopeWhere(principal) } });
    if (!existing) throw new NotFoundException("OCR record not found");

    const data = parsed.data;
    if (data.locationId) await this.verifyLocationAccess(principal, data.locationId);

    const updated = await this.prisma.ocrRecord.update({
      where: { id: existing.id },
      data: {
        ...(data.locationId !== undefined ? { locationId: data.locationId } : {}),
        ...(data.documentKind !== undefined ? { documentKind: data.documentKind } : {}),
        ...(data.vendor !== undefined ? { vendor: data.vendor || null } : {}),
        ...(data.referenceNumber !== undefined ? { referenceNumber: data.referenceNumber || null } : {}),
        ...(data.documentDate !== undefined ? { documentDate: data.documentDate || null } : {}),
        ...(data.dueDate !== undefined ? { dueDate: data.dueDate || null } : {}),
        ...(data.subtotal !== undefined ? { subtotal: parseDecimalStr(data.subtotal) } : {}),
        ...(data.tax !== undefined ? { tax: parseDecimalStr(data.tax) } : {}),
        ...(data.total !== undefined ? { total: parseDecimalStr(data.total) } : {}),
        ...(data.notes !== undefined ? { notes: data.notes || null } : {}),
        ...(data.extractedFields !== undefined ? { extractedFields: data.extractedFields as unknown as Prisma.InputJsonValue } : {}),
        ...(data.lineItems !== undefined ? { lineItems: data.lineItems as unknown as Prisma.InputJsonValue } : {}),
        ...(data.detectedTables !== undefined ? { detectedTables: data.detectedTables as unknown as Prisma.InputJsonValue } : {}),
        wasEdited: true,
      },
      include: { location: { select: { id: true, code: true, name: true } } },
    });

    await this.audit.record({
      organizationId: principal.organizationId!,
      actorUserId: principal.userId,
      action: "ocr_record.updated",
      targetType: "ocr_record",
      targetId: updated.id,
      correlationId: principal.correlationId,
    });

    return updated;
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/approve")
  async approveAndSave(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = approveSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.ocrRecord.findFirst({ where: { id, ...this.scopeWhere(principal) } });
    if (!existing) throw new NotFoundException("OCR record not found");

    const { destination, createObligation, autoCreateProducts, finalData } = parsed.data;
    const needsPerm = (perm: (typeof PERMISSIONS)[keyof typeof PERMISSIONS], msg: string) => {
      if (!principal.isPlatformAdmin && (!principal.role || !roleHasPermission(principal.role, perm))) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION, message: msg });
      }
    };
    if (destination === "fuel_delivery" || destination === "fuel_invoice") {
      needsPerm(PERMISSIONS.FUEL_WRITE, "Fuel permission is required to save into Fuel");
    }
    if (destination === "inventory_receipt") {
      needsPerm(PERMISSIONS.INVENTORY_WRITE, "Inventory permission is required to save into Inventory");
    }

    const locationId =
      finalData?.locationId !== undefined ? finalData.locationId : (parsed.data.locationId ?? existing.locationId);
    if (locationId) await this.verifyLocationAccess(principal, locationId);
    if (destination !== "ocr_records" && !locationId) {
      throw new BadRequestException("Choose a store before saving to this destination");
    }

    const vendor = (finalData?.vendor !== undefined ? finalData.vendor : existing.vendor)?.trim() || null;
    const referenceNumber =
      (finalData?.referenceNumber !== undefined ? finalData.referenceNumber : existing.referenceNumber)?.trim() || null;
    const documentDate =
      (finalData?.documentDate !== undefined ? finalData.documentDate : existing.documentDate)?.trim() || null;
    const dueDate = (finalData?.dueDate !== undefined ? finalData.dueDate : existing.dueDate)?.trim() || null;
    const subtotalStr =
      finalData?.subtotal !== undefined ? parseDecimalStr(finalData.subtotal) : existing.subtotal?.toString() ?? null;
    const taxStr = finalData?.tax !== undefined ? parseDecimalStr(finalData.tax) : existing.tax?.toString() ?? null;
    const totalStr = finalData?.total !== undefined ? parseDecimalStr(finalData.total) : existing.total?.toString() ?? null;
    const documentKind = finalData?.documentKind ?? existing.documentKind;
    const notes = finalData?.notes !== undefined ? finalData.notes : existing.notes;
    const lineItems = (finalData?.lineItems ?? existing.lineItems) as OcrColumnRow[];
    const extractedFields = finalData?.extractedFields ?? existing.extractedFields;
    const detectedTables = (finalData?.detectedTables ?? existing.detectedTables) as OcrDetectedTable[];

    let postedTargetType = "ocr_record";
    let postedTargetId = existing.id;

    if (destination === "fuel_delivery") {
      const fuelLines = lineItems
        .filter((l) => l.fuelGrade && l.quantity && Number(l.quantity) > 0)
        .map((l) => ({
          grade: l.fuelGrade,
          gallons: l.quantity.replace(/,/g, ""),
          dayPrice: parseDecimalStr(l.unitPrice),
        }));
      if (fuelLines.length === 0) {
        throw new BadRequestException("Add at least one row with a Fuel Grade and Qty (gallons) before saving to Fuel Delivery");
      }
      const ticket = (referenceNumber || `OCR-${existing.id.slice(0, 8)}`).slice(0, 80);
      const result = await this.fuelFlow.logDelivery(principal, {
        locationId: locationId!,
        supplierName: vendor,
        ticket,
        deliveredAt: (documentDate ? dateOnlyToInstant(documentDate) : new Date()).toISOString(),
        lines: fuelLines,
        sourceDocumentId: existing.documentId ?? undefined,
      });
      postedTargetType = "fuel_delivery";
      postedTargetId = result.deliveryIds[0] ?? existing.id;
    } else if (destination === "fuel_invoice") {
      const fuelLines = lineItems
        .filter((l) => l.fuelGrade && l.quantity && Number(l.quantity) > 0)
        .map((l) => ({
          grade: l.fuelGrade,
          gallons: l.quantity.replace(/,/g, ""),
          unitPrice: l.unitPrice.replace(/[$,\s]/g, ""),
          amount: parseDecimalStr(l.amount),
        }));
      if (fuelLines.length === 0 || fuelLines.some((l) => !l.unitPrice)) {
        throw new BadRequestException("Each fuel row needs Fuel Grade, Qty (gallons), and Unit Price");
      }
      if (!referenceNumber) throw new BadRequestException("Enter an Invoice # before saving to Fuel Invoice");
      const invoice = await this.fuelFlow.enterInvoice(principal, {
        locationId: locationId ?? null,
        supplierName: vendor,
        invoiceNumber: referenceNumber,
        invoiceDate: documentDate ?? new Date().toISOString().slice(0, 10),
        dueDate,
        ticket: null,
        deliveryDate: documentDate,
        lines: fuelLines,
        taxes: taxStr,
        freight: null,
        fees: null,
        total: totalStr ?? subtotalStr,
        sourceDocumentId: existing.documentId ?? undefined,
      });
      postedTargetType = "supplier_invoice";
      postedTargetId = invoice.id;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (destination === "inventory_receipt") {
        const candidateLines = lineItems.filter(
          (l) => (l.code.trim() || (l.upc ?? "").trim() || (autoCreateProducts && l.description.trim())) && l.quantity.trim(),
        );
        if (candidateLines.length === 0) {
          throw new BadRequestException(
            'Add a Qty (and SKU/UPC or Description) on at least one row, or save to "OCR Records" or "Bills & Renewals".',
          );
        }
        const prepared: Array<{ productId: string; quantity: string; converted: string; unitCost: string | null }> = [];
        for (const item of candidateLines) {
          const rawCode = item.code.trim();
          const rawUpc = (item.upc ?? "").trim();
          const canonicalUpc = normalizeUpc(rawUpc) ?? normalizeUpc(rawCode);
          const upcCandidates = canonicalUpc ? buildBarcodeCandidates(canonicalUpc).candidates : [];
          const generatedSku =
            rawCode ||
            canonicalUpc ||
            `OCR-${crypto.createHash("sha1").update(item.description.trim()).digest("hex").slice(0, 10).toUpperCase()}`;

          const parsedPack = Number(String(item.casePackSize ?? "").replace(/[^0-9]/g, ""));
          const packSize = Number.isInteger(parsedPack) && parsedPack >= 1 && parsedPack <= 500 ? parsedPack : null;

          const meta: Record<string, string> = {};
          if (item.size?.trim()) meta.size = item.size.trim();
          if (vendor?.trim()) meta.vendor = vendor.trim();
          const bottleCostDec = parseDecimalStr(item.bottleCost ?? "");
          const casePriceDec = parseDecimalStr(item.unitPrice ?? "");
          if (bottleCostDec) meta.netBottleCost = bottleCostDec;
          if (casePriceDec) meta.casePrice = casePriceDec;

          let product = await tx.product.findFirst({
            where: {
              organizationId: orgId,
              OR: [
                { sku: generatedSku },
                ...(upcCandidates.length > 0 ? [{ upc: { in: upcCandidates, mode: "insensitive" as const } }] : []),
              ],
            },
            include: { packageConversions: true },
          });

          if (!product && autoCreateProducts) {
            product = await tx.product.create({
              data: {
                organizationId: orgId,
                sku: generatedSku.slice(0, 80),
                upc: canonicalUpc,
                name: (item.description.trim() || generatedSku).slice(0, 160),
                casePackSize: packSize ?? 1,
                customFields: meta as Prisma.InputJsonValue,
              },
              include: { packageConversions: true },
            });
            if (packSize && packSize > 1) {
              await tx.packageConversion.create({
                data: {
                  organizationId: orgId,
                  productId: product.id,
                  fromUnit: "case",
                  toUnit: product.baseUnit,
                  multiplier: packSize,
                },
              });
            }
          } else if (product) {
            const existingCustom =
              product.customFields && typeof product.customFields === "object" && !Array.isArray(product.customFields)
                ? (product.customFields as Record<string, unknown>)
                : {};
            const shouldUpgradePack = Boolean(packSize && packSize > 1 && (!product.casePackSize || product.casePackSize <= 1));
            const patchData: Prisma.ProductUpdateInput = {};
            if (!product.upc && canonicalUpc) patchData.upc = canonicalUpc;
            if (shouldUpgradePack && packSize) patchData.casePackSize = packSize;
            if (Object.keys(meta).length > 0) {
              patchData.customFields = { ...existingCustom, ...meta } as Prisma.InputJsonValue;
            }
            if (Object.keys(patchData).length > 0) {
              product = await tx.product.update({
                where: { id: product.id },
                data: patchData,
                include: { packageConversions: true },
              });
            }
            if (shouldUpgradePack && packSize) {
              const hasConv = product.packageConversions.some((c) => c.fromUnit === "case" && c.toUnit === product!.baseUnit);
              if (!hasConv) {
                await tx.packageConversion.create({
                  data: {
                    organizationId: orgId,
                    productId: product.id,
                    fromUnit: "case",
                    toUnit: product.baseUnit,
                    multiplier: packSize,
                  },
                });
              }
            }
          }

          if (!product) {
            throw new BadRequestException(
              `No product in Inventory matches "${generatedSku}". Check "Auto-add missing items to Inventory" or save to "OCR Records".`,
            );
          }
          const qty = item.quantity.trim().replace(/,/g, "");
          if (!/^\d+(?:\.\d{1,4})?$/.test(qty) || Number(qty) <= 0) {
            throw new BadRequestException(`${product.name}: enter a positive quantity`);
          }
          const mult =
            product.packageConversions.find((c) => c.fromUnit === "case" && c.toUnit === "each")?.multiplier ??
            product.casePackSize ??
            1;
          const unitCost = bottleCostDec ?? casePriceDec;
          prepared.push({ productId: product.id, quantity: qty, converted: (Number(qty) * Number(mult)).toFixed(4), unitCost });
        }

        const receipt = await tx.receipt.create({
          data: {
            organizationId: orgId,
            locationId: locationId!,
            referenceNumber: (referenceNumber ?? existing.id).slice(0, 120),
            status: "draft",
            createdByUserId: principal.userId,
            notes: `Saved from OCR Scanner (${existing.fileName})`,
          },
        });
        for (const p of prepared) {
          await tx.receiptLine.create({
            data: {
              organizationId: orgId,
              receiptId: receipt.id,
              productId: p.productId,
              receivedQuantity: p.quantity,
              receivedUnit: "case",
              convertedEachQty: p.converted,
              ...(p.unitCost ? { unitCost: p.unitCost } : {}),
            },
          });
        }
        postedTargetType = "inventory_receipt";
        postedTargetId = receipt.id;
      }

      if (existing.documentId) {
        const doc = await tx.document.update({
          where: { id: existing.documentId },
          data: {
            status: "verified",
            documentType: DOCUMENT_CATEGORIES.has(documentKind) ? documentKind : "general_document",
            ...(referenceNumber ? { referenceNumber: referenceNumber.slice(0, 120) } : {}),
            ...(vendor ? { issuer: vendor.slice(0, 160) } : {}),
            ...(totalStr ? { amount: totalStr } : {}),
            ...(dueDate ? { dueDate: dateOnlyToInstant(dueDate) } : {}),
            details: {
              ocrRecordId: existing.id,
              saveDestination: destination,
              fields: extractedFields,
              lineItems,
              detectedTables,
              approvedByUserId: principal.userId,
              approvedAt: new Date().toISOString(),
            } as unknown as Prisma.InputJsonValue,
          },
        });

        if (locationId) {
          await tx.documentLocation.upsert({
            where: { documentId_locationId: { documentId: doc.id, locationId } },
            create: { organizationId: orgId, documentId: doc.id, locationId },
            update: {},
          });
        }

        if (destination === "vault") {
          postedTargetType = "document";
          postedTargetId = doc.id;
          if (createObligation || dueDate) {
            const obligation = await tx.obligation.create({
              data: {
                organizationId: orgId,
                documentId: doc.id,
                locationId: locationId ?? null,
                obligationType: OBLIGATION_TYPE[documentKind] ?? "other",
                title: (vendor ? `${vendor}${referenceNumber ? ` #${referenceNumber}` : ""}` : doc.title).slice(0, 160),
                dueDate: dueDate ? dateOnlyToInstant(dueDate) : null,
                amount: totalStr,
                status: "upcoming",
                customFields: { createdFromOcrRecordId: existing.id },
              },
            });
            postedTargetType = "obligation";
            postedTargetId = obligation.id;
          }
        }
      }

      return tx.ocrRecord.update({
        where: { id: existing.id },
        data: {
          locationId: locationId ?? null,
          status: "approved",
          documentKind,
          saveDestination: destination,
          postedTargetType,
          postedTargetId,
          vendor,
          referenceNumber,
          documentDate,
          dueDate,
          subtotal: subtotalStr,
          tax: taxStr,
          total: totalStr,
          notes: notes || null,
          extractedFields: extractedFields as unknown as Prisma.InputJsonValue,
          lineItems: lineItems as unknown as Prisma.InputJsonValue,
          detectedTables: detectedTables as unknown as Prisma.InputJsonValue,
          wasEdited: existing.wasEdited || Boolean(finalData),
          reviewedByUserId: principal.userId,
          approvedAt: new Date(),
        },
        include: { location: { select: { id: true, code: true, name: true } } },
      });
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "ocr_record.approved",
      targetType: "ocr_record",
      targetId: updated.id,
      correlationId: principal.correlationId,
      metadata: { destination, postedTargetType, postedTargetId, locationId },
    });

    return { record: updated, postedTargetType, postedTargetId, destination };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/reject")
  async rejectRecord(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: { notes?: string },
  ) {
    const existing = await this.prisma.ocrRecord.findFirst({ where: { id, ...this.scopeWhere(principal) } });
    if (!existing) throw new NotFoundException("OCR record not found");

    const updated = await this.prisma.ocrRecord.update({
      where: { id: existing.id },
      data: {
        status: "rejected",
        reviewedByUserId: principal.userId,
        notes: body?.notes?.trim() || existing.notes,
      },
    });

    await this.audit.record({
      organizationId: principal.organizationId!,
      actorUserId: principal.userId,
      action: "ocr_record.rejected",
      targetType: "ocr_record",
      targetId: existing.id,
      correlationId: principal.correlationId,
    });

    return updated;
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Delete(":id")
  async deleteRecord(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const existing = await this.prisma.ocrRecord.findFirst({ where: { id, ...this.scopeWhere(principal) } });
    if (!existing) throw new NotFoundException("OCR record not found");

    await this.prisma.ocrRecord.delete({ where: { id: existing.id } });

    if (existing.documentId && existing.status !== "approved") {
      try {
        const [remainingOcr, obs] = await Promise.all([
          this.prisma.ocrRecord.count({ where: { documentId: existing.documentId } }),
          this.prisma.obligation.count({ where: { documentId: existing.documentId } }),
        ]);
        if (remainingOcr === 0 && obs === 0) {
          await this.prisma.document.delete({ where: { id: existing.documentId } });
        }
      } catch {
        // Ignore orphan document cleanup errors when referenced by job/review history.
      }
    }

    await this.audit.record({
      organizationId: principal.organizationId!,
      actorUserId: principal.userId,
      action: "ocr_record.deleted",
      targetType: "ocr_record",
      targetId: existing.id,
      correlationId: principal.correlationId,
      metadata: { fileName: existing.fileName },
    });

    return { deleted: true, id: existing.id };
  }
}
