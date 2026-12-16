import { groupDocument, groupOpenAIPages, type DocumentReading } from "@businessos/integrations";
import { convertToBaseEaches, normalizeFuelGrade, sameFuelGrade } from "@businessos/business-rules";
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
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ERROR_CODES, PERMISSIONS, roleHasPermission } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { dateOnlyToInstant, FuelFlowService } from "../fuel/fuel-flow.service.js";
import { PrismaService } from "../prisma/prisma.service.js";

const patchReviewTaskSchema = z.object({
  proposedData: z.record(z.unknown()),
  targetModuleKey: z.enum(["fuel_delivery", "fuel_invoice", "document", "inventory_receipt"]).optional(),
  reviewNotes: z.string().max(1000).optional(),
});

const approveReviewTaskSchema = z.object({
  locationId: z.string().uuid().optional(),
  finalData: z.record(z.unknown()).optional(),
  reviewNotes: z.string().max(1000).optional(),
  createObligation: z.boolean().default(false),
});

const rejectReviewTaskSchema = z.object({
  reviewNotes: z.string().min(2).max(1000),
});

const DOCUMENT_CATEGORIES = new Set(["utility_bill", "license", "insurance_permit", "general_document"]);

const OBLIGATION_TYPE: Record<string, "utility_bill" | "license_renewal" | "insurance" | "other"> = {
  utility_bill: "utility_bill",
  license: "license_renewal",
  insurance_permit: "insurance",
};

/** A value the reviewer typed (a top-level key) wins over the value read from the file (fields list). */
function valueOf(data: Record<string, unknown>, key: string): string | null {
  const direct = data[key];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  if (typeof direct === "number" && Number.isFinite(direct)) return String(direct);
  if (Array.isArray(data.fields)) {
    for (const f of data.fields as Array<Record<string, unknown>>) {
      if (f && f.key === key && typeof f.value === "string" && f.value.trim()) return f.value.trim();
    }
  }
  return null;
}

function text(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim().replace(/[$,]/g, "");
  return null;
}

interface FuelLineDraft {
  grade: string;
  gallons: string;
  price: string | null;
  amount: string | null;
}

/**
 * Fuel lines come from, in order: the lines the reviewer edited (fuelLines), the single-line
 * fields older reviews use (quantityGallons), or the lines read from the file (lineItems).
 */
function fuelLinesFrom(data: Record<string, unknown>): FuelLineDraft[] {
  if (Array.isArray(data.fuelLines) && data.fuelLines.length > 0) {
    return (data.fuelLines as Array<Record<string, unknown>>)
      .map((l) => ({
        grade: normalizeFuelGrade(typeof l.grade === "string" ? l.grade : ""),
        gallons: text(l.gallons) ?? "",
        price: text(l.unitPrice) ?? text(l.dayPrice) ?? text(l.price),
        amount: text(l.amount),
      }))
      .filter((l) => l.grade && l.gallons);
  }
  const items = Array.isArray(data.lineItems)
    ? (data.lineItems as Array<Record<string, unknown>>).filter((l) => typeof l.fuelGrade === "string" && text(l.quantity))
    : [];
  const flatGallons = text(data.quantityGallons);
  if (flatGallons && items.length <= 1) {
    const grade = typeof data.fuelGrade === "string" && data.fuelGrade ? data.fuelGrade : typeof items[0]?.fuelGrade === "string" ? (items[0]!.fuelGrade as string) : "Regular";
    return [{ grade: normalizeFuelGrade(grade), gallons: flatGallons, price: text(data.quotedUnitPrice), amount: null }];
  }
  return items.map((l) => ({
    grade: normalizeFuelGrade(l.fuelGrade as string),
    gallons: text(l.quantity) ?? "",
    price: text(l.unitPrice),
    amount: text(l.amount),
  }));
}

function receiptLinesFrom(data: Record<string, unknown>): Array<{ sku: string; cases: string }> {
  if (Array.isArray(data.receiptLines) && data.receiptLines.length > 0) {
    return (data.receiptLines as Array<Record<string, unknown>>)
      .map((l) => ({ sku: String(l.sku ?? "").trim(), cases: text(l.quantityCases) ?? text(l.cases) ?? "" }))
      .filter((l) => l.sku);
  }
  const sku = typeof data.sku === "string" ? data.sku.trim() : "";
  return sku ? [{ sku, cases: text(data.quantityCases) ?? "" }] : [];
}

@ApiTags("Human-in-the-Loop AI Review Center")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("review/tasks")
export class ReviewController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(FuelFlowService) private readonly fuelFlow: FuelFlowService,
  ) {}

  private visibleTasks(principal: AuthenticatedPrincipal): Prisma.ReviewTaskWhereInput {
    if (principal.allowedLocationIds === "ALL") return { organizationId: principal.organizationId! };
    return { organizationId: principal.organizationId!, documentVersion: { document: { OR: [
      { documentLocations: { some: { locationId: { in: principal.allowedLocationIds } } } },
      ...(principal.role === "regional_manager" || principal.role === "reviewer_accountant" ? [{ scopeType: "organization" as const }] : []),
    ] } } };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get()
  async listTasks(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("status") status?: "pending_review" | "approved" | "rejected",
  ) {
    return this.prisma.reviewTask.findMany({
      where: {
        ...this.visibleTasks(principal),
        ...(status ? { status } : {}),
      },
      include: {
        documentVersion: {
          select: {
            id: true,
            documentId: true,
            fileName: true,
            mimeType: true,
            sourceChannel: true,
            sha256Hash: true,
            createdAt: true,
          },
        },
        extractionRun: {
          select: {
            id: true,
            providerName: true,
            modelName: true,
            isMock: true,
            documentType: true,
            evidence: true,
            warnings: true,
            validationErrors: true,
            createdAt: true,
          },
        },
        corrections: {
          orderBy: { createdAt: "desc" },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Patch(":id")
  async editProposedTask(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = patchReviewTaskSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;

    const existing = await this.prisma.reviewTask.findFirst({
      where: { id, ...this.visibleTasks(principal) },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Review task not found" });
    }
    if (existing.status !== "pending_review") {
      throw new ConflictException({
        code: "REVIEW_TASK_ALREADY_FINALIZED",
        message: `Cannot edit review task in status '${existing.status}'`,
      });
    }

    const oldData = (existing.proposedData ?? {}) as Record<string, unknown>;
    const newData = parsed.data.proposedData;
    const changedKeys = Object.keys(newData).filter(
      (key) => JSON.stringify(oldData[key] ?? null) !== JSON.stringify(newData[key] ?? null),
    );

    const updated = await this.prisma.$transaction(async (tx) => {
      for (const fieldKey of changedKeys) {
        await tx.reviewCorrection.create({
          data: {
            organizationId: orgId,
            reviewTaskId: existing.id,
            fieldKey,
            originalValue: (oldData[fieldKey] ?? null) as Prisma.InputJsonValue,
            correctedValue: (newData[fieldKey] ?? null) as Prisma.InputJsonValue,
            correctedByUserId: principal.userId,
          },
        });
      }

      return tx.reviewTask.update({
        where: { id: existing.id },
        data: {
          proposedData: newData as Prisma.InputJsonValue,
          ...(parsed.data.targetModuleKey ? { targetModuleKey: parsed.data.targetModuleKey } : {}),
          ...(parsed.data.reviewNotes !== undefined ? { reviewNotes: parsed.data.reviewNotes } : {}),
        },
        include: { corrections: true },
      });
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "review_task.corrected",
      targetType: "review_task",
      targetId: existing.id,
      correlationId: principal.correlationId,
      metadata: { changedKeys },
    });

    return updated;
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/regroup")
  async regroup(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string, @Body() body: unknown) {
    const parsed = z.object({ starts: z.array(z.number().int().positive()).min(1) }).safeParse(body);
    if (!parsed.success) throw new BadRequestException("Enter the first page of each document");
    const task = await this.prisma.reviewTask.findFirst({ where: { id, ...this.visibleTasks(principal) }, include: { extractionRun: true } });
    if (!task) throw new NotFoundException("Review not found");
    const original = task.extractionRun.extractedPayload as Record<string, unknown>;
    const pageReadings = original.pageReadings as DocumentReading["pageReadings"];
    if (!pageReadings?.length) throw new BadRequestException("This file has no saved page text. Upload it with page boundaries.");
    const starts = [...new Set(parsed.data.starts)].sort((a,b)=>a-b);
    if (starts[0] !== 1 || starts.some(p => p > pageReadings.length)) throw new BadRequestException("Include page 1 and use existing page numbers");
    const savedPages = original.openAIPages as Parameters<typeof groupOpenAIPages>[0] | undefined;
    const groups = savedPages ? groupOpenAIPages(savedPages, starts)
      : groupDocument({ method: "pdf_text", text: "", pages: pageReadings.length, pageReadings, warnings: [], ocrConfidence: null }, starts);
    const result = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "DocumentVersion" WHERE id=${task.documentVersionId}::uuid FOR UPDATE`;
      const siblings = await tx.reviewTask.findMany({ where: { organizationId: principal.organizationId!, documentVersionId: task.documentVersionId } });
      if (siblings.some(t => t.status === "approved")) throw new ConflictException("An approved document cannot be regrouped");
      await tx.reviewTask.updateMany({ where: { documentVersionId: task.documentVersionId, organizationId: principal.organizationId!, status: "pending_review" }, data: { status: "rejected", reviewNotes: "Replaced by corrected page grouping" } });
      const ids = [];
      for (const g of groups) {
        const category = g.kind === "other" || g.kind === "bill" ? "general_document" : g.kind;
        const data = { ...(task.proposedData as Record<string, unknown>), category, sourcePages:g.pages, fields:g.fields, lineItems:g.lineItems, warnings:g.warnings, textPreview:g.text.slice(0,6000) };
        // Remove flat values and previous corrections belonging to a different page group.
        for (const key of ["invoiceNumber","vendor","total","amount","deliveryReference","deliveryDate","fuelGrade","quantityGallons","quotedUnitPrice","fuelLines","receiptLines","quantityCases","sku","dueDate"]) delete data[key as keyof typeof data];
        const created = await tx.reviewTask.create({data:{ organizationId:principal.organizationId!,documentVersionId:task.documentVersionId,extractionRunId:task.extractionRunId,targetModuleKey:category==="fuel_invoice"||category==="fuel_delivery"||category==="inventory_receipt"?category:"document",status:"pending_review",proposedData:data as unknown as Prisma.InputJsonValue }});
        ids.push(created.id);
      }
      return ids;
    });
    await this.audit.record({organizationId:principal.organizationId!,actorUserId:principal.userId,action:"review_task.regrouped",targetType:"review_task",targetId:id,correlationId:principal.correlationId,metadata:{starts,reviewIds:result}});
    return { reviewIds:result };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/approve")
  async approveTask(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = approveReviewTaskSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;

    const initialTask = await this.prisma.reviewTask.findFirst({
      where: { id, ...this.visibleTasks(principal) },
      include: { documentVersion: true },
    });
    if (!initialTask) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Review task not found" });
    }
    if (initialTask.status === "rejected") {
      throw new ConflictException({
        code: "REVIEW_TASK_REJECTED",
        message: "Rejected review task cannot be approved or posted",
      });
    }
    if (initialTask.status === "approved") {
      return {
        idempotentReplay: true,
        task: initialTask,
        postedTargetType: initialTask.postedTargetType,
        postedTargetId: initialTask.postedTargetId,
      };
    }

    const module = initialTask.targetModuleKey;
    const needs = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS], message: string) => {
      if (!principal.isPlatformAdmin && (!principal.role || !roleHasPermission(principal.role, permission))) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION, message });
      }
    };
    if (module === "fuel_delivery" || module === "fuel_invoice") needs(PERMISSIONS.FUEL_WRITE, "Fuel permission is required to approve fuel paperwork");
    if (module === "inventory_receipt") needs(PERMISSIONS.INVENTORY_WRITE, "Inventory permission is required to approve a stock receipt");

    const baseProposed = (initialTask.proposedData ?? {}) as Record<string, unknown>;
    const mergedData: Record<string, unknown> = {
      ...baseProposed,
      ...(parsed.data.finalData ?? {}),
    };

    const selectedLocation = parsed.data.locationId ?? (typeof mergedData.locationId === "string" ? mergedData.locationId : undefined);
    if (selectedLocation) {
      const allowed = principal.allowedLocationIds === "ALL" || principal.allowedLocationIds.includes(selectedLocation);
      const location = await this.prisma.location.findFirst({ where: { id: selectedLocation, organizationId: orgId } });
      if (!allowed || !location) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "You do not have access to this store" });
    }
    if (!selectedLocation) throw new BadRequestException("Choose and verify the receiving store");
    const documentId = initialTask.documentVersion.documentId;

    // Claim the task first, so two people pressing Approve post it once.
    const claim = await this.prisma.reviewTask.updateMany({
      where: { id: initialTask.id, organizationId: orgId, status: "pending_review" },
      data: { status: "approved", reviewedByUserId: principal.userId, reviewedAt: new Date() },
    });
    if (claim.count === 0) {
      const replay = await this.prisma.reviewTask.findUniqueOrThrow({ where: { id: initialTask.id } });
      return { idempotentReplay: true, task: replay, postedTargetType: replay.postedTargetType, postedTargetId: replay.postedTargetId };
    }

    let postedTargetType = "document";
    let postedTargetId: string = documentId;
    try {
      if (module === "fuel_delivery") {
        if (!selectedLocation) throw new BadRequestException("Pick the store that received the fuel");
        const lines = fuelLinesFrom(mergedData);
        if (lines.length === 0) throw new BadRequestException("Enter the gallons delivered for at least one grade");
        const ticket = (valueOf(mergedData, "bolReference") ?? valueOf(mergedData, "deliveryReference") ?? `DOC-${initialTask.documentVersion.id.slice(0, 8)}`).slice(0, 80);
        const existing = await this.prisma.fuelDelivery.findMany({ where: { organizationId: orgId, bolReference: ticket } });
        const already = lines.map((l) => existing.find((d) => sameFuelGrade(d.fuelGrade, l.grade)));
        if (already.every(Boolean)) {
          // The same ticket was logged by hand or from another copy of the paperwork.
          postedTargetId = already[0]!.id;
        } else {
          const date = valueOf(mergedData, "deliveryDate") ?? valueOf(mergedData, "loadDate") ?? valueOf(mergedData, "documentDate");
          const result = await this.fuelFlow.logDelivery(principal, {
            locationId: selectedLocation,
            supplierName: valueOf(mergedData, "vendor"),
            ticket,
            deliveredAt: (date ? dateOnlyToInstant(date) : new Date()).toISOString(),
            lines: lines.map((l) => ({ grade: l.grade, gallons: l.gallons, dayPrice: l.price })),
            sourceDocumentId: documentId,
          });
          postedTargetId = result.deliveryIds[0]!;
        }
        postedTargetType = "fuel_delivery";
      } else if (module === "fuel_invoice") {
        const lines = fuelLinesFrom(mergedData);
        if (lines.length === 0) throw new BadRequestException("Enter at least one fuel line: grade, gallons and price per gallon");
        const missingPrice = lines.find((l) => !l.price);
        if (missingPrice) throw new BadRequestException(`${missingPrice.grade}: enter the price per gallon on the invoice`);
        const invoiceNumber = valueOf(mergedData, "invoiceNumber");
        if (!invoiceNumber) throw new BadRequestException("Enter the invoice number");
        const storeWasPicked = Boolean(parsed.data.locationId) || mergedData.locationChosen === true;
        const invoice = await this.fuelFlow.enterInvoice(principal, {
          locationId: storeWasPicked ? (selectedLocation ?? null) : null,
          supplierName: valueOf(mergedData, "vendor"),
          invoiceNumber,
          invoiceDate: valueOf(mergedData, "invoiceDate") ?? valueOf(mergedData, "documentDate") ?? new Date().toISOString().slice(0, 10),
          dueDate: valueOf(mergedData, "dueDate"),
          ticket: valueOf(mergedData, "bolReference"),
          deliveryDate: valueOf(mergedData, "deliveryDate") ?? valueOf(mergedData, "loadDate"),
          lines: lines.map((l) => ({ grade: l.grade, gallons: l.gallons, unitPrice: l.price!, amount: l.amount })),
          taxes: valueOf(mergedData, "tax"),
          freight: valueOf(mergedData, "freight"),
          fees: valueOf(mergedData, "fees"),
          total: valueOf(mergedData, "total") ?? valueOf(mergedData, "amount"),
          sourceDocumentId: documentId,
        });
        postedTargetType = "supplier_invoice";
        postedTargetId = invoice.id;
      } else if (module === "inventory_receipt") {
        if (!selectedLocation) throw new BadRequestException("Pick the store that received the stock");
        const lines = receiptLinesFrom(mergedData);
        if (lines.length === 0) throw new BadRequestException("Add at least one product with a case count");
        const receipt = await this.prisma.$transaction(async (tx) => {
          const prepared = [];
          for (const line of lines) {
            const product = await tx.product.findFirst({
              where: { organizationId: orgId, OR: [{ sku: line.sku }, ...(line.sku ? [{ upc: line.sku }] : [])] },
              include: { packageConversions: true },
            });
            if (!product) throw new BadRequestException(`No product has SKU or UPC "${line.sku}". Pick a product or add it first.`);
            const quantity = z.string().regex(/^\d+(?:\.\d{1,4})?$/).safeParse(line.cases);
            if (!quantity.success || Number(quantity.data) <= 0) throw new BadRequestException(`${product.name}: enter the number of cases`);
            const multiplier =
              product.packageConversions.find((c) => c.fromUnit === "case" && c.toUnit === "each")?.multiplier ?? product.casePackSize;
            if (!multiplier) throw new BadRequestException(`${product.name}: set how many come in a case before approving`);
            prepared.push({ product, quantity: quantity.data, multiplier });
          }
          const created = await tx.receipt.create({
            data: {
              organizationId: orgId,
              locationId: selectedLocation,
              referenceNumber: (valueOf(mergedData, "invoiceNumber") ?? valueOf(mergedData, "deliveryReference") ?? initialTask.id).slice(0, 120),
              status: "draft",
              createdByUserId: principal.userId,
              notes: `From uploaded document ${documentId}`,
            },
          });
          for (const p of prepared) {
            await tx.receiptLine.create({
              data: {
                organizationId: orgId,
                receiptId: created.id,
                productId: p.product.id,
                receivedQuantity: p.quantity,
                receivedUnit: "case",
                convertedEachQty: convertToBaseEaches(p.quantity, p.multiplier),
              },
            });
          }
          return created;
        });
        postedTargetType = "inventory_receipt";
        postedTargetId = receipt.id;
      }

      // Every module keeps the file and everything read from it on the document.
      await this.prisma.$transaction(async (tx) => {
        const category = typeof mergedData.category === "string" ? mergedData.category : null;
        const asDate = (v: string | null) => (v ? dateOnlyToInstant(v) : null);
        const dueDate = asDate(valueOf(mergedData, "dueDate"));
        const expiryDate = asDate(valueOf(mergedData, "expiryDate"));
        const amountText = valueOf(mergedData, "total") ?? valueOf(mergedData, "amount");
        const amount = amountText && Number.isFinite(Number(amountText.replace(/[$,]/g, ""))) ? Number(amountText.replace(/[$,]/g, "")).toFixed(4) : null;
        const reference = valueOf(mergedData, "invoiceNumber") ?? valueOf(mergedData, "bolReference") ?? valueOf(mergedData, "licenseNumber") ?? valueOf(mergedData, "accountNumber") ?? valueOf(mergedData, "deliveryReference");
        const vendor = valueOf(mergedData, "vendor");
        const doc = await tx.document.update({
          where: { id: documentId },
          data: {
            status: "verified",
            ...(category && DOCUMENT_CATEGORIES.has(category) ? { documentType: category } : {}),
            ...(reference ? { referenceNumber: reference.slice(0, 120) } : {}),
            ...(vendor ? { issuer: vendor.slice(0, 160) } : {}),
            ...(amount ? { amount } : {}),
            ...(dueDate ? { dueDate } : {}),
            ...(expiryDate ? { expiryDate } : {}),
            details: {
              kind: mergedData.kind ?? null,
              category,
              readMethod: mergedData.readMethod ?? null,
              fields: Array.isArray(mergedData.fields) ? mergedData.fields : [],
              lineItems: Array.isArray(mergedData.lineItems) ? mergedData.lineItems : [],
              fuelLines: Array.isArray(mergedData.fuelLines) ? mergedData.fuelLines : [],
              receiptLines: Array.isArray(mergedData.receiptLines) ? mergedData.receiptLines : [],
              approvedByUserId: principal.userId,
              approvedAt: new Date().toISOString(),
            } as Prisma.InputJsonValue,
          },
        });

        if (module === "document" && (parsed.data.createObligation || dueDate || expiryDate)) {
          const kindWord = category === "license" ? "license" : category === "insurance_permit" ? "policy" : category === "utility_bill" ? "bill" : null;
          const obligation = await tx.obligation.create({
            data: {
              organizationId: orgId,
              documentId: doc.id,
              locationId: selectedLocation ?? null,
              obligationType: OBLIGATION_TYPE[category ?? ""] ?? "other",
              title: (vendor && kindWord ? `${vendor} ${kindWord}` : vendor ?? doc.title).slice(0, 160),
              dueDate,
              expiryDate,
              amount,
              status: "upcoming",
              customFields: { createdFromReviewTaskId: initialTask.id },
            },
          });
          postedTargetType = "obligation";
          postedTargetId = obligation.id;
        }

        await tx.reviewTask.update({
          where: { id: initialTask.id },
          data: {
            approvedData: mergedData as Prisma.InputJsonValue,
            postedTargetType,
            postedTargetId,
            reviewNotes: parsed.data.reviewNotes ?? initialTask.reviewNotes,
          },
        });

        if (parsed.data.finalData) {
          for (const [fieldKey, val] of Object.entries(parsed.data.finalData)) {
            if (JSON.stringify(baseProposed[fieldKey] ?? null) !== JSON.stringify(val ?? null)) {
              await tx.reviewCorrection.create({
                data: {
                  organizationId: orgId,
                  reviewTaskId: initialTask.id,
                  fieldKey,
                  originalValue: (baseProposed[fieldKey] ?? null) as Prisma.InputJsonValue,
                  correctedValue: (val ?? null) as Prisma.InputJsonValue,
                  correctedByUserId: principal.userId,
                },
              });
            }
          }
        }

        await tx.processingJob.updateMany({
          where: { organizationId: orgId, documentVersionId: initialTask.documentVersionId, status: "needs_review" },
          data: { status: "posted" },
        });
      });
    } catch (err) {
      // Nothing was posted, or the posting failed: put the task back in Inbox with the reason.
      await this.prisma.reviewTask.update({
        where: { id: initialTask.id },
        data: { status: "pending_review", reviewedByUserId: null, reviewedAt: null },
      });
      throw err;
    }

    const task = await this.prisma.reviewTask.findUniqueOrThrow({ where: { id: initialTask.id } });
    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "review_task.approved",
      targetType: "review_task",
      targetId: initialTask.id,
      correlationId: principal.correlationId,
      metadata: { postedTargetType, postedTargetId },
    });

    return { idempotentReplay: false, task, postedTargetType, postedTargetId };
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/reject")
  async rejectTask(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = rejectReviewTaskSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;

    const existing = await this.prisma.reviewTask.findFirst({
      where: { id, ...this.visibleTasks(principal) },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Review task not found" });
    }
    if (existing.status === "approved") {
      throw new ConflictException({
        code: "REVIEW_TASK_ALREADY_APPROVED",
        message: "Approved review task cannot be rejected after posting",
      });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const task = await tx.reviewTask.update({
        where: { id: existing.id },
        data: {
          status: "rejected",
          reviewedByUserId: principal.userId,
          reviewedAt: new Date(),
          reviewNotes: parsed.data.reviewNotes,
        },
      });

      await tx.processingJob.updateMany({
        where: {
          organizationId: orgId,
          documentVersionId: existing.documentVersionId,
          status: "needs_review",
        },
        data: { status: "validated" },
      });

      return task;
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "review_task.rejected",
      targetType: "review_task",
      targetId: existing.id,
      correlationId: principal.correlationId,
      metadata: { reason: parsed.data.reviewNotes },
    });

    return {
      rejected: true,
      postingBlocked: true,
      evidencePreserved: true,
      task: updated,
    };
  }
}
