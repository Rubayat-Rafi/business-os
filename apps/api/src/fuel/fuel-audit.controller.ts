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
import { evaluateTwoStageFuelAudit } from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createSupplierSchema = z.object({
  name: z.string().min(2).max(120),
  supplierCode: z.string().min(2).max(40),
});

const createContractSchema = z.object({
  supplierId: z.string().uuid(),
  contractCode: z.string().min(2).max(60),
  name: z.string().min(2).max(120),
  effectiveFrom: z.string().datetime(),
  effectiveTo: z.string().datetime().nullable().optional(),
  pricingBasis: z.enum(["delivery_date", "loading_date", "rack_time", "fixed_contract"]).default("delivery_date"),
  basePricePerGallon: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
  freightPerGallon: z.string().regex(/^\d+(?:\.\d{1,4})?$/).default("0.0000"),
  discountPerGallon: z.string().regex(/^\d+(?:\.\d{1,4})?$/).default("0.0000"),
  toleranceCentsPerGal: z.string().regex(/^\d+(?:\.\d{1,4})?$/).default("0.0050"),
});

const createPriceNoticeSchema = z.object({
  supplierId: z.string().uuid(),
  locationId: z.string().uuid().nullable().optional(),
  effectiveDate: z.string().datetime(),
  fuelGrade: z.string().min(2).max(40),
  quotedUnitPrice: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
  notes: z.string().max(500).optional(),
});

const createInvoiceSchema = z.object({
  locationId: z.string().uuid(),
  supplierId: z.string().uuid().nullable().optional(),
  invoiceNumber: z.string().min(2).max(80),
  invoiceDate: z.string().datetime(),
  isCorrectionOfId: z.string().uuid().nullable().optional(),
  isCreditNote: z.boolean().default(false),
  totalTaxes: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/).default("0"),
  totalFreight: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/).default("0"),
  totalFees: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/).default("0"),
  totalDiscounts: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/).default("0"),
  invoiceTotal: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/),
  lines: z.array(
    z.object({
      fuelGrade: z.string().min(2).max(40),
      invoicedQuantity: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
      invoicedUnitPrice: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
      lineSubtotal: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/),
      fuelDeliveryId: z.string().uuid().optional(),
    }),
  ).min(1),
});

const runReconciliationSchema = z.object({
  locationId: z.string().uuid(),
  fuelDeliveryId: z.string().uuid().nullable().optional(),
  supplierInvoiceId: z.string().uuid().nullable().optional(),
  contractId: z.string().uuid().nullable().optional(),
  priceNoticeId: z.string().uuid().nullable().optional(),
  expectedFeesTotal: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
});

const reviewReconciliationSchema = z.object({
  action: z.enum(["verify", "dispute", "credit_requested", "resolve", "credit_received"]),
  disputedAmount: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
  recoveredCreditAmount: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
  proofDocumentId: z.string().uuid().optional(),
  note: z.string().max(500).optional(),
});

@ApiTags("Fuel Audit & Two-Stage Reconciliation")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("fuel")
export class FuelAuditController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("suppliers")
  async listSuppliers(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.prisma.supplier.findMany({
      where: { organizationId: principal.organizationId! },
      orderBy: { name: "asc" },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("suppliers")
  async createSupplier(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createSupplierSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    const existing = await this.prisma.supplier.findUnique({
      where: { organizationId_supplierCode: { organizationId: orgId, supplierCode: parsed.data.supplierCode } },
    });
    if (existing) {
      throw new ConflictException({ code: ERROR_CODES.CONFLICT_DUPLICATE_KEY, message: "Supplier code exists" });
    }
    return this.prisma.supplier.create({
      data: { organizationId: orgId, name: parsed.data.name, supplierCode: parsed.data.supplierCode },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("contracts")
  async listContracts(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.prisma.supplierContract.findMany({
      where: { organizationId: principal.organizationId! },
      include: { supplier: { select: { id: true, name: true, supplierCode: true } } },
      orderBy: { effectiveFrom: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("contracts")
  async createContract(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createContractSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    const sup = await this.prisma.supplier.findFirst({ where: { id: parsed.data.supplierId, organizationId: orgId } });
    if (!sup) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Supplier not found" });

    return this.prisma.supplierContract.create({
      data: {
        organizationId: orgId,
        supplierId: sup.id,
        contractCode: parsed.data.contractCode,
        name: parsed.data.name,
        effectiveFrom: new Date(parsed.data.effectiveFrom),
        effectiveTo: parsed.data.effectiveTo ? new Date(parsed.data.effectiveTo) : null,
        pricingBasis: parsed.data.pricingBasis,
        basePricePerGallon: parsed.data.basePricePerGallon ?? null,
        freightPerGallon: parsed.data.freightPerGallon,
        discountPerGallon: parsed.data.discountPerGallon,
        toleranceCentsPerGal: parsed.data.toleranceCentsPerGal,
      },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("price-notices")
  async listPriceNotices(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.prisma.priceNotice.findMany({
      where: { organizationId: principal.organizationId! },
      include: { supplier: { select: { id: true, name: true } } },
      orderBy: { effectiveDate: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("price-notices")
  async createPriceNotice(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createPriceNoticeSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    const sup = await this.prisma.supplier.findFirst({ where: { id: parsed.data.supplierId, organizationId: orgId } });
    if (!sup) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Supplier not found" });

    return this.prisma.priceNotice.create({
      data: {
        organizationId: orgId,
        supplierId: sup.id,
        locationId: parsed.data.locationId ?? null,
        effectiveDate: new Date(parsed.data.effectiveDate),
        fuelGrade: parsed.data.fuelGrade,
        quotedUnitPrice: parsed.data.quotedUnitPrice,
        notes: parsed.data.notes ?? null,
        createdByUserId: principal.userId,
      },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("invoices")
  async listInvoices(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    return this.prisma.supplierInvoice.findMany({
      where:
        principal.allowedLocationIds === "ALL"
          ? { organizationId: orgId }
          : { organizationId: orgId, locationId: { in: principal.allowedLocationIds } },
      include: { lines: { include: { allocations: true } } },
      orderBy: { invoiceDate: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("invoices")
  async createInvoice(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createInvoiceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    const loc = await this.prisma.location.findFirst({
      where: { id: parsed.data.locationId, organizationId: orgId },
    });
    if (!loc) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid location" });

    const existingSameNum = await this.prisma.supplierInvoice.findFirst({
      where: { organizationId: orgId, invoiceNumber: parsed.data.invoiceNumber },
    });
    if (existingSameNum && !parsed.data.isCorrectionOfId && !parsed.data.isCreditNote) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: `Invoice "${parsed.data.invoiceNumber}" already exists; submit with isCorrectionOfId or isCreditNote=true to record a revised invoice or credit note`,
      });
    }

    const invoice = await this.prisma.$transaction(async (tx) => {
      const inv = await tx.supplierInvoice.create({
        data: {
          organizationId: orgId,
          locationId: loc.id,
          supplierId: parsed.data.supplierId ?? null,
          invoiceNumber: parsed.data.invoiceNumber,
          invoiceDate: new Date(parsed.data.invoiceDate),
          isCorrectionOfId: parsed.data.isCorrectionOfId ?? null,
          isCreditNote: parsed.data.isCreditNote,
          totalTaxes: parsed.data.totalTaxes,
          totalFreight: parsed.data.totalFreight,
          totalFees: parsed.data.totalFees,
          totalDiscounts: parsed.data.totalDiscounts,
          invoiceTotal: parsed.data.invoiceTotal,
          status: "needs_review",
          createdByUserId: principal.userId,
        },
      });

      for (const line of parsed.data.lines) {
        const createdLine = await tx.invoiceLine.create({
          data: {
            organizationId: orgId,
            supplierInvoiceId: inv.id,
            fuelGrade: line.fuelGrade,
            invoicedQuantity: line.invoicedQuantity,
            invoicedUnitPrice: line.invoicedUnitPrice,
            lineSubtotal: line.lineSubtotal,
          },
        });

        if (line.fuelDeliveryId) {
          const delivery = await tx.fuelDelivery.findFirst({
            where: { id: line.fuelDeliveryId, organizationId: orgId },
          });
          if (!delivery) {
            throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE, message: "Invalid delivery reference" });
          }
          await tx.deliveryInvoiceAllocation.create({
            data: {
              organizationId: orgId,
              fuelDeliveryId: delivery.id,
              invoiceLineId: createdLine.id,
              allocatedGallons: line.invoicedQuantity,
            },
          });
        }
      }

      return inv;
    });

    return this.prisma.supplierInvoice.findUnique({
      where: { id: invoice.id },
      include: { lines: { include: { allocations: true } } },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Patch("invoices/:id")
  async updateInvoice(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      invoiceNumber: z.string().min(2).max(80).optional(),
      invoiceDate: z.string().datetime().optional(),
      totalTaxes: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
      totalFreight: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
      totalFees: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
      totalDiscounts: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
      invoiceTotal: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
      expectedUpdatedAt: z.string().datetime().optional(),
      reason: z.string().max(300).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.supplierInvoice.findFirst({ where: { id, organizationId: orgId } });
    if (!existing) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Invoice not found" });
    if (existing.locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(existing.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    if (parsed.data.expectedUpdatedAt && new Date(parsed.data.expectedUpdatedAt).getTime() !== existing.updatedAt.getTime()) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_VERSION_MISMATCH,
        message: "Invoice was modified by another user. Refresh before saving.",
      });
    }

    const updated = await this.prisma.supplierInvoice.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.invoiceNumber !== undefined ? { invoiceNumber: parsed.data.invoiceNumber } : {}),
        ...(parsed.data.invoiceDate !== undefined ? { invoiceDate: new Date(parsed.data.invoiceDate) } : {}),
        ...(parsed.data.totalTaxes !== undefined ? { totalTaxes: parsed.data.totalTaxes } : {}),
        ...(parsed.data.totalFreight !== undefined ? { totalFreight: parsed.data.totalFreight } : {}),
        ...(parsed.data.totalFees !== undefined ? { totalFees: parsed.data.totalFees } : {}),
        ...(parsed.data.totalDiscounts !== undefined ? { totalDiscounts: parsed.data.totalDiscounts } : {}),
        ...(parsed.data.invoiceTotal !== undefined ? { invoiceTotal: parsed.data.invoiceTotal } : {}),
      },
      include: { lines: { include: { allocations: true } } },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel.invoice.updated",
      targetType: "supplier_invoice",
      targetId: updated.id,
      correlationId: principal.correlationId,
      metadata: { reason: parsed.data.reason ?? null },
    });

    return updated;
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("reconciliations")
  async listReconciliations(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    return this.prisma.fuelReconciliation.findMany({
      where: {
        organizationId: orgId,
        ...(locationId ? { locationId } : {}),
        ...(principal.allowedLocationIds !== "ALL" && !locationId
          ? { locationId: { in: principal.allowedLocationIds } }
          : {}),
      },
      include: {
        location: { select: { id: true, code: true, name: true } },
        fuelDelivery: { select: { id: true, bolReference: true, fuelGrade: true, quantityGallons: true, quotedUnitPrice: true } },
        invoice: { select: { id: true, invoiceNumber: true, invoiceTotal: true, isCreditNote: true } },
        contract: { select: { id: true, contractCode: true, name: true } },
        disputeEvents: { orderBy: { createdAt: "desc" } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("reconciliations/run")
  async runReconciliation(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = runReconciliationSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const delivery = parsed.data.fuelDeliveryId
      ? await this.prisma.fuelDelivery.findFirst({ where: { id: parsed.data.fuelDeliveryId, organizationId: orgId } })
      : null;
    const invoice = parsed.data.supplierInvoiceId
      ? await this.prisma.supplierInvoice.findFirst({
          where: { id: parsed.data.supplierInvoiceId, organizationId: orgId },
          include: { lines: true },
        })
      : null;
    const contract = parsed.data.contractId
      ? await this.prisma.supplierContract.findFirst({ where: { id: parsed.data.contractId, organizationId: orgId } })
      : null;
    const notice = parsed.data.priceNoticeId
      ? await this.prisma.priceNotice.findFirst({ where: { id: parsed.data.priceNoticeId, organizationId: orgId } })
      : null;

    const firstInvLine = invoice?.lines[0];
    const contractPrice = contract?.basePricePerGallon ? contract.basePricePerGallon.toString() : null;
    const quotedPrice = notice?.quotedUnitPrice
      ? notice.quotedUnitPrice.toString()
      : delivery?.quotedUnitPrice
        ? delivery.quotedUnitPrice.toString()
        : null;

    const invoicedFees = invoice
      ? (
          Number(invoice.totalFreight.toString()) +
          Number(invoice.totalFees.toString()) -
          Number(invoice.totalDiscounts.toString())
        ).toFixed(4)
      : "0.0000";

    const auditResult = evaluateTwoStageFuelAudit({
      deliveredQuantity: delivery ? delivery.quantityGallons.toString() : null,
      contractExpectedPrice: contractPrice,
      quotedUnitPrice: quotedPrice,
      invoicedQuantity: firstInvLine ? firstInvLine.invoicedQuantity.toString() : null,
      invoicedUnitPrice: firstInvLine ? firstInvLine.invoicedUnitPrice.toString() : null,
      tolerancePerGallon: contract ? contract.toleranceCentsPerGal.toString() : "0.0050",
      expectedFeesTotal: parsed.data.expectedFeesTotal ?? "0.0000",
      invoicedFeesTotal: invoicedFees,
    });

    const recon = await this.prisma.$transaction(async (tx) => {
      const rec = await tx.fuelReconciliation.create({
        data: {
          organizationId: orgId,
          locationId: parsed.data.locationId,
          fuelDeliveryId: delivery?.id ?? null,
          supplierInvoiceId: invoice?.id ?? null,
          contractId: contract?.id ?? null,
          priceNoticeId: notice?.id ?? null,
          status: auditResult.status,
          expectedUnitPrice: contractPrice,
          quotedUnitPrice: quotedPrice,
          invoicedUnitPrice: firstInvLine ? firstInvLine.invoicedUnitPrice.toString() : null,
          deliveredQuantity: delivery ? delivery.quantityGallons.toString() : null,
          invoicedQuantity: firstInvLine ? firstInvLine.invoicedQuantity.toString() : null,
          quoteVarianceAmount: auditResult.quoteVarianceAmount,
          priceVarianceAmount: auditResult.priceVarianceAmount,
          quantityVarianceAmount: auditResult.quantityVarianceAmount,
          feesVarianceAmount: auditResult.feesVarianceAmount,
          potentialExposureAmount: auditResult.potentialExposureAmount,
          verifiedDiscrepancyAmount: auditResult.verifiedDiscrepancyAmount,
          evidence: {
            basisNote: auditResult.basisNote,
            bolReference: delivery?.bolReference ?? null,
            invoiceNumber: invoice?.invoiceNumber ?? null,
            contractCode: contract?.contractCode ?? null,
          } as Prisma.InputJsonValue,
        },
      });

      if (auditResult.status === "discrepancy_verified" || auditResult.status === "flagged_unverified") {
        await tx.taskItem.create({
          data: {
            organizationId: orgId,
            locationId: parsed.data.locationId,
            moduleKey: "fuel_delivery",
            targetType: "fuel_reconciliation",
            targetId: rec.id,
            title: `Fuel discrepancy flagged (${auditResult.potentialExposureAmount} USD)`,
            severity: auditResult.status === "discrepancy_verified" ? "high" : "medium",
            status: "open",
          },
        });
      }

      return rec;
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel.reconciliation.run",
      targetType: "fuel_reconciliation",
      targetId: recon.id,
      correlationId: principal.correlationId,
      metadata: { status: recon.status, potentialExposure: recon.potentialExposureAmount.toString() },
    });

    return recon;
  }

  @RequirePermissions(PERMISSIONS.FUEL_DISPUTE_APPROVE)
  @Post("reconciliations/:id/review")
  async reviewReconciliation(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = reviewReconciliationSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    const rec = await this.prisma.fuelReconciliation.findFirst({ where: { id, organizationId: orgId } });
    if (!rec) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Reconciliation not found" });

    if (parsed.data.action === "credit_received" && !parsed.data.proofDocumentId && !parsed.data.recoveredCreditAmount) {
      throw new BadRequestException("recoveredCreditAmount is required to claim credit_received");
    }

    const statusMap = {
      verify: "discrepancy_verified",
      dispute: "disputed",
      credit_requested: "credit_requested",
      resolve: "resolved",
      credit_received: "credit_received",
    } as const;

    return this.prisma.$transaction(async (tx) => {
      const next = await tx.fuelReconciliation.update({
        where: { id: rec.id },
        data: {
          status: statusMap[parsed.data.action],
          disputedAmount:
            parsed.data.action === "dispute"
              ? (parsed.data.disputedAmount ?? rec.potentialExposureAmount)
              : rec.disputedAmount,
          recoveredCreditAmount:
            parsed.data.action === "credit_received"
              ? (parsed.data.recoveredCreditAmount ?? rec.disputedAmount)
              : rec.recoveredCreditAmount,
          reviewedByUserId: principal.userId,
          reviewedAt: new Date(),
        },
      });

      await tx.disputeEvent.create({
        data: {
          organizationId: orgId,
          reconciliationId: rec.id,
          eventType: parsed.data.action,
          amount: parsed.data.recoveredCreditAmount ?? parsed.data.disputedAmount ?? rec.potentialExposureAmount,
          note: parsed.data.note ?? null,
          proofDocumentId: parsed.data.proofDocumentId ?? null,
          actorUserId: principal.userId,
        },
      });

      return next;
    });
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("reconciliations/:id/dispute-packet")
  async getDisputePacket(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const orgId = principal.organizationId!;
    const rec = await this.prisma.fuelReconciliation.findFirst({
      where: { id, organizationId: orgId },
      include: {
        location: true,
        fuelDelivery: true,
        invoice: { include: { lines: true } },
        contract: true,
        priceNotice: true,
        disputeEvents: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!rec) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Reconciliation not found" });
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(rec.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    return {
      generatedAtUtc: new Date().toISOString(),
      reconciliationId: rec.id,
      location: { code: rec.location.code, name: rec.location.name },
      contract: rec.contract ? { contractCode: rec.contract.contractCode, pricingBasis: rec.contract.pricingBasis } : null,
      delivery: rec.fuelDelivery,
      invoice: rec.invoice,
      summary: {
        status: rec.status,
        expectedUnitPrice: rec.expectedUnitPrice?.toString() ?? null,
        quotedUnitPrice: rec.quotedUnitPrice?.toString() ?? null,
        invoicedUnitPrice: rec.invoicedUnitPrice?.toString() ?? null,
        priceVarianceAmount: rec.priceVarianceAmount.toString(),
        quantityVarianceAmount: rec.quantityVarianceAmount.toString(),
        feesVarianceAmount: rec.feesVarianceAmount.toString(),
        potentialExposureAmount: rec.potentialExposureAmount.toString(),
        verifiedDiscrepancyAmount: rec.verifiedDiscrepancyAmount.toString(),
        disputedAmount: rec.disputedAmount.toString(),
        recoveredCreditAmount: rec.recoveredCreditAmount.toString(),
      },
      disputeEvents: rec.disputeEvents,
    };
  }
}
