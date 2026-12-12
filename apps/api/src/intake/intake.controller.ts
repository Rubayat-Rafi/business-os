import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Inject,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  createAiProviderFromEnv,
  findFields,
  prepareUpload,
  readDocument,
  type FoundField,
  type FoundLineItem,
  type SuggestedDocumentKind,
} from "@businessos/integrations";
import { ERROR_CODES, PERMISSIONS, roleHasPermission } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import crypto from "node:crypto";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { LocalPrivateStorageService } from "../storage/local-storage.service.js";

const MAX_FILE_BYTES = 15 * 1024 * 1024;

const intakeSchema = z.object({
  fileName: z.string().min(1).max(160),
  mimeType: z.string().min(3).max(100).default("application/pdf"),
  contentBase64: z.string().min(1),
  targetHint: z
    .enum(["auto", "fuel", "fuel_delivery", "fuel_invoice", "inventory", "bill", "license", "utility_bill", "insurance_permit", "general_document"])
    .default("auto"),
  locationId: z.string().uuid().optional(),
  /** Keep the file and read it, with no Inbox review. Used for a ticket photo attached while logging a delivery. */
  attachOnly: z.boolean().optional().default(false),
});

/** What the upload is filed as. The review screen lets a person change it. */
type Category = "fuel_delivery" | "fuel_invoice" | "inventory_receipt" | "utility_bill" | "license" | "insurance_permit" | "general_document";

const HINT_TO_CATEGORY: Record<string, Category | null> = {
  auto: null,
  fuel: null,
  fuel_delivery: "fuel_delivery",
  fuel_invoice: "fuel_invoice",
  inventory: "inventory_receipt",
  bill: "utility_bill",
  utility_bill: "utility_bill",
  license: "license",
  insurance_permit: "insurance_permit",
  general_document: "general_document",
};

function categoryFromKind(kind: SuggestedDocumentKind, text: string): Category {
  switch (kind) {
    case "fuel_delivery":
    case "fuel_invoice":
    case "inventory_receipt":
      return kind;
    case "license":
      return /\b(insurance|policy|insured)\b/i.test(text) ? "insurance_permit" : "license";
    case "bill":
      if (/\b(insurance|policy|premium)\b/i.test(text)) return "insurance_permit";
      if (/\b(electric\w*|power|water|sewer|utility|utilities|kwh|internet|phone|waste|trash|natural gas|service period)\b/i.test(text)) return "utility_bill";
      // A supplier invoice for cases or SKUs is a stock delivery, not a bill to file.
      if (/\b(cases?|cs|sku|upc|pk|pack|units?|restock)\b/i.test(text)) return "inventory_receipt";
      return "general_document";
    default:
      return "general_document";
  }
}

function moduleFor(category: Category): string {
  if (category === "fuel_delivery" || category === "fuel_invoice" || category === "inventory_receipt") return category;
  return "document";
}

function field(fields: FoundField[], ...keys: string[]): string | null {
  for (const key of keys) {
    const f = fields.find((x) => x.key === key && x.value);
    if (f) return f.value;
  }
  return null;
}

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

const PROMPT_INJECTION = /ignore\s+(all\s+)?previous\s+instructions|system\s+prompt|exfiltrate/i;

@ApiTags("Document upload and reading")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("intake")
export class IntakeController {
  private readonly aiAdapter = createAiProviderFromEnv();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocalPrivateStorageService) private readonly storage: LocalPrivateStorageService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /**
   * Saves any PDF, photo or text file, reads it on this server (PDF text, or OCR for photos and scans),
   * and opens a review in Inbox with every value it found. Nothing is posted until a person approves.
   */
  @Post("pdf-extract-save")
  async extractAndSave(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = intakeSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    // Document access may upload anything. A person who may only log deliveries may attach a ticket photo, for one of their stores.
    const may = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS]) =>
      principal.isPlatformAdmin || Boolean(principal.role && roleHasPermission(principal.role, permission));
    if (!may(PERMISSIONS.DOCUMENT_WRITE)) {
      const ticketPhoto = parsed.data.attachOnly && parsed.data.targetHint === "fuel_delivery" && Boolean(parsed.data.locationId);
      if (!may(PERMISSIONS.FUEL_DELIVERY_LOG) || !ticketPhoto) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION, message: "Your account cannot upload documents" });
      }
    }

    const orgId = principal.organizationId!;
    const rawBytes = Buffer.from(parsed.data.contentBase64, "base64");
    if (rawBytes.byteLength === 0) throw new BadRequestException("The file is empty");
    if (rawBytes.byteLength > MAX_FILE_BYTES) throw new BadRequestException("The file is larger than 15 MB");
    // An iPhone (HEIC) photo is stored and read as a JPEG of the same picture. Other files are kept as uploaded.
    const upload = await prepareUpload({
      bytes: rawBytes,
      mimeType: resolveMimeType(parsed.data.fileName, parsed.data.mimeType),
      fileName: parsed.data.fileName,
    });
    const bytes = Buffer.from(upload.bytes);
    const mimeType = upload.mimeType;
    const fileName = upload.fileName;

    const location = parsed.data.locationId
      ? await this.prisma.location.findFirst({ where: { id: parsed.data.locationId, organizationId: orgId } })
      : await this.prisma.location.findFirst({
          where:
            principal.allowedLocationIds === "ALL"
              ? { organizationId: orgId }
              : { organizationId: orgId, id: { in: principal.allowedLocationIds } },
          orderBy: { code: "asc" },
        });
    if (!location) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Pick a store first" });
    }
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(location.id)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "You do not have access to this store" });
    }

    // 1. Read the file here. No file content leaves this server in this step.
    const startedAt = Date.now();
    const reading = await readDocument({ bytes, mimeType, fileName });
    const found = findFields(reading.text);
    const fields: FoundField[] = [...found.fields];
    const lineItems: FoundLineItem[] = found.lineItems;
    const warnings = [...reading.warnings];
    if (PROMPT_INJECTION.test(reading.text)) {
      warnings.push("The file contains text that looks like instructions to a computer. It was treated as plain text.");
    }

    // 2. Optional: a configured AI model may add values the reader missed. A person still reviews them.
    let aiUsage: { provider: string; model: string; inputTokens: number; outputTokens: number; latencyMs: number; isMock: boolean } | null = null;
    if (!this.aiAdapter.isMock && reading.text.trim().length > 0) {
      try {
        const ai = await this.aiAdapter.extract(
          { organizationId: orgId, documentVersionId: "pending", mimeType, fileName, textContent: reading.text.slice(0, 12000) },
          { invoiceNumber: "string", bolReference: "string", invoiceDate: "date", deliveryDate: "date", dueDate: "date", expiryDate: "date", total: "decimal", vendor: "string", accountNumber: "string" },
          { schemaVersion: 2, modelTier: "fast" },
        );
        aiUsage = ai.usage;
        for (const [key, value] of Object.entries(ai.extracted)) {
          if (value === null || value === undefined || value === "" || fields.some((f) => f.key === key)) continue;
          fields.push({ key, label: key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()), value: String(value), type: "text", evidence: "Suggested by the AI model. Check it against the file." });
        }
        warnings.push(...ai.warnings);
      } catch {
        warnings.push("The AI model did not answer. The values below come from the local reader only.");
      }
    }

    const hinted = HINT_TO_CATEGORY[parsed.data.targetHint] ?? null;
    let category: Category = hinted ?? categoryFromKind(found.kind, reading.text);
    if (parsed.data.targetHint === "fuel" && category !== "fuel_invoice") category = found.kind === "fuel_invoice" ? "fuel_invoice" : "fuel_delivery";
    if (!hinted && found.kind === "other") {
      const second = await this.aiAdapter.classify(
        { organizationId: orgId, documentVersionId: "pending", mimeType, fileName, textContent: reading.text || fileName },
        1,
      );
      const map: Record<string, Category> = {
        fuel_delivery: "fuel_delivery",
        utility_bill: "utility_bill",
        inventory_receipt: "inventory_receipt",
        license: "license",
        insurance_permit: "insurance_permit",
      };
      const pick = map[second.documentType] ?? "general_document";
      // The keyword classifier files any "invoice" as fuel. Only accept fuel when fuel words are present.
      category = pick === "fuel_delivery" && !/\b(gal|gallons?|bol|diesel|fuel|unleaded|ulsd)\b/i.test(`${fileName} ${reading.text}`) ? "general_document" : pick;
    }
    if (!hinted && category === "utility_bill" && lineItems.filter((l) => l.unit && /case|cs|pk|pack|ea|each/i.test(l.unit)).length > 0) {
      category = "inventory_receipt";
    }

    const fuelLine = lineItems.find((l) => l.fuelGrade);
    const productLine = lineItems.find((l) => !l.fuelGrade);
    const legacy = {
      deliveryReference: field(fields, "bolReference", "invoiceNumber", "poNumber"),
      deliveryDate: field(fields, "deliveryDate", "loadDate", "documentDate", "invoiceDate"),
      quantityGallons: fuelLine?.quantity ?? null,
      quotedUnitPrice: fuelLine?.unitPrice ?? null,
      fuelGrade: fuelLine?.fuelGrade ?? null,
      quantityCases: productLine?.quantity ?? null,
      sku: productLine?.productCode ?? null,
      amount: field(fields, "total", "subtotal"),
      dueDate: field(fields, "dueDate", "expiryDate"),
    };
    const textPreview = reading.text.slice(0, 6000);
    const details = {
      kind: found.kind,
      readMethod: reading.method,
      convertedFrom: upload.convertedFrom,
      ocrConfidence: reading.ocrConfidence,
      pages: reading.pages,
      fields,
      lineItems,
    };

    const docId = crypto.randomUUID();
    const stored = await this.storage.putObject({
      organizationId: orgId,
      documentId: docId,
      versionNumber: 1,
      fileName,
      bytes,
    });

    const outcome = await this.prisma.$transaction(async (tx) => {
      // Serialize duplicate uploads within the organization.
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id=${orgId}::uuid FOR UPDATE`;
      const existingVersion = await tx.documentVersion.findFirst({
        where: { organizationId: orgId, sha256Hash: stored.sha256Hash },
      });

      if (existingVersion) {
        const existingTask = await tx.reviewTask.findFirst({
          where: { organizationId: orgId, documentVersionId: existingVersion.id },
          orderBy: { createdAt: "desc" },
        });
        if (existingTask && !parsed.data.attachOnly) {
          const visibleDocument = await tx.document.findFirst({
            where: {
              id: existingVersion.documentId,
              organizationId: orgId,
              ...(principal.allowedLocationIds === "ALL"
                ? {}
                : { documentLocations: { some: { locationId: { in: principal.allowedLocationIds } } } }),
            },
          });
          if (!visibleDocument) throw new ForbiddenException("This file is saved under a store you cannot open");
          return {
            savedTargetType: "review_task",
            savedTargetId: existingTask.id,
            documentId: existingVersion.documentId,
            documentVersionId: existingVersion.id,
            resolvedCategory: category,
            locationCode: location.code,
            summaryMessage: "This file was uploaded before. Its review is in Inbox.",
            duplicate: true,
            extracted: existingTask.proposedData,
          };
        }
      }

      let savedDocId = existingVersion?.documentId ?? docId;
      let savedVersionId = existingVersion?.id ?? "";

      const asDate = (value: string | null) => (value && !Number.isNaN(Date.parse(value)) ? new Date(`${value.slice(0, 10)}T12:00:00.000Z`) : null);
      const amount = legacy.amount && Number.isFinite(Number(legacy.amount)) ? Number(legacy.amount).toFixed(4) : null;

      if (!existingVersion) {
        const doc = await tx.document.create({
          data: {
            id: docId,
            organizationId: orgId,
            uploadedByUserId: principal.userId,
            documentType: category === "inventory_receipt" ? "general_document" : category,
            title: fileName,
            issuer: field(fields, "vendor")?.slice(0, 160) ?? null,
            referenceNumber: field(fields, "invoiceNumber", "bolReference", "licenseNumber", "accountNumber")?.slice(0, 120) ?? null,
            issueDate: asDate(field(fields, "issueDate", "invoiceDate", "documentDate")),
            dueDate: asDate(field(fields, "dueDate")),
            expiryDate: category === "license" || category === "insurance_permit" ? asDate(field(fields, "expiryDate", "dueDate")) : null,
            amount,
            status: "draft",
            scopeType: "locations",
            customFields: {},
            details: details as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.documentLocation.create({ data: { organizationId: orgId, documentId: doc.id, locationId: location.id } });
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
        savedDocId = doc.id;
        savedVersionId = version.id;
      }

      if (aiUsage) {
        await tx.modelUsage.create({
          data: {
            organizationId: orgId,
            providerName: aiUsage.provider,
            modelName: aiUsage.model,
            operation: "document_intake_extract",
            inputTokens: aiUsage.inputTokens,
            outputTokens: aiUsage.outputTokens,
            latencyMs: aiUsage.latencyMs,
            isMock: aiUsage.isMock,
          },
        });
      }

      const run = await tx.extractionRun.create({
        data: {
          organizationId: orgId,
          documentVersionId: savedVersionId,
          schemaVersion: 2,
          providerName: aiUsage ? aiUsage.provider : "local-reader",
          modelName: aiUsage ? aiUsage.model : reading.method,
          isMock: false,
          documentType: category,
          extractedPayload: { ...legacy, ...details } as unknown as Prisma.InputJsonValue,
          evidence: fields.map((f) => ({ field: f.key, page: 1, text: f.evidence })) as Prisma.InputJsonValue,
          warnings: warnings as Prisma.InputJsonValue,
        },
      });

      const proposedData = {
        ...legacy,
        locationId: location.id,
        locationChosen: Boolean(parsed.data.locationId),
        category,
        ...details,
        warnings,
        textPreview,
      };
      const count = fields.length + lineItems.length;
      if (parsed.data.attachOnly) {
        return {
          savedTargetType: "document",
          savedTargetId: savedDocId,
          documentId: savedDocId,
          documentVersionId: savedVersionId,
          resolvedCategory: category,
          locationCode: location.code,
          summaryMessage:
            reading.method === "unreadable" || count === 0
              ? `Saved "${fileName}". No values could be read from it, so type them in.`
              : `Saved "${fileName}". Values read from it are filled in. Check them before saving.`,
          duplicate: Boolean(existingVersion),
          extracted: proposedData,
        };
      }

      const task = await tx.reviewTask.create({
        data: {
          organizationId: orgId,
          documentVersionId: savedVersionId,
          extractionRunId: run.id,
          targetModuleKey: moduleFor(category),
          status: "pending_review",
          proposedData: proposedData as unknown as Prisma.InputJsonValue,
        },
      });

      const how =
        reading.method === "image_ocr" ? "read the photo with OCR" : reading.method === "pdf_ocr" ? "read the scanned PDF with OCR" : reading.method === "unreadable" ? "could not read text from it" : "read its text";
      return {
        savedTargetType: "review_task",
        savedTargetId: task.id,
        documentId: savedDocId,
        documentVersionId: savedVersionId,
        resolvedCategory: category,
        locationCode: location.code,
        summaryMessage:
          reading.method === "unreadable"
            ? `Saved "${fileName}". BusinessOS ${how}. Open Inbox to type the details next to the file.`
            : `Saved "${fileName}" and ${how}: ${count} value${count === 1 ? "" : "s"} found. Check them in Inbox.`,
        duplicate: false,
        extracted: proposedData,
      };
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: parsed.data.attachOnly ? "document_intake.attached" : "document_intake.review_requested",
      targetType: outcome.savedTargetType,
      targetId: outcome.savedTargetId,
      correlationId: principal.correlationId,
      metadata: {
        fileName,
        resolvedCategory: outcome.resolvedCategory,
        readMethod: reading.method,
        fieldsFound: fields.length,
        lineItemsFound: lineItems.length,
        readMs: Date.now() - startedAt,
      },
    });

    return outcome;
  }
}
