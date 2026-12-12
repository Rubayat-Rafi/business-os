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
import {
  computeInventoryBalance,
  computeReorderSuggestion,
  convertToBaseEaches,
  formatDecimalScaled,
  parseDecimalScaled,
} from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createProductSchema = z.object({
  sku: z.string().min(2).max(64),
  upc: z.string().max(32).nullable().optional(),
  name: z.string().min(2).max(160),
  baseUnit: z.string().default("each"),
  casePackSize: z.number().int().min(1).nullable().optional(),
});

const createReceiptSchema = z.object({
  locationId: z.string().uuid(),
  supplierId: z.string().uuid().nullable().optional(),
  referenceNumber: z.string().min(2).max(80),
  notes: z.string().max(500).optional(),
  lines: z.array(
    z.object({
      productId: z.string().uuid(),
      receivedQuantity: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
      receivedUnit: z.enum(["each", "case"]).default("case"),
      unitCost: z.string().regex(/^\d+(?:\.\d{1,4})?$/).optional(),
    }),
  ).min(1),
});

const physicalCountSchema = z.object({
  locationId: z.string().uuid(),
  productId: z.string().uuid(),
  countedEaches: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
  reason: z.string().max(300).optional(),
});

const externalSnapshotSchema = z.object({
  locationId: z.string().uuid(),
  productId: z.string().uuid(),
  quantityEaches: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
  asOfUtc: z.string().datetime(),
  sourceSystem: z.string().min(2).max(80),
});

const previewImportSchema = z.object({
  locationId: z.string().uuid(),
  sourceType: z.enum(["csv", "xml", "json_fixture"]).default("csv"),
  fileName: z.string().min(1).max(160),
  rows: z.array(
    z.object({
      providerTransactionId: z.string().min(1),
      lineId: z.string().min(1),
      skuOrUpc: z.string().min(1),
      quantity: z.string().regex(/^\d+(?:\.\d{1,4})?$/),
      transactionType: z.enum(["sale", "return", "void"]).default("sale"),
      eventTimeUtc: z.string().datetime(),
    }),
  ).min(1),
});

@ApiTags("Inventory & Universal POS Imports")
@ApiBearerAuth()
@RequireTenantScope()
@Controller()
export class InventoryController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  @Get("products")
  async listProducts(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.prisma.product.findMany({
      where: { organizationId: principal.organizationId! },
      include: { packageConversions: true },
      orderBy: { name: "asc" },
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("products")
  async createProduct(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createProductSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    const existing = await this.prisma.product.findUnique({
      where: { organizationId_sku: { organizationId: orgId, sku: parsed.data.sku } },
    });
    if (existing) throw new ConflictException({ code: ERROR_CODES.CONFLICT_DUPLICATE_KEY, message: "SKU exists" });

    return this.prisma.$transaction(async (tx) => {
      const prod = await tx.product.create({
        data: {
          organizationId: orgId,
          sku: parsed.data.sku,
          upc: parsed.data.upc ?? null,
          name: parsed.data.name,
          baseUnit: parsed.data.baseUnit,
          casePackSize: parsed.data.casePackSize ?? null,
        },
      });
      if (parsed.data.casePackSize) {
        await tx.packageConversion.create({
          data: {
            organizationId: orgId,
            productId: prod.id,
            fromUnit: "case",
            toUnit: parsed.data.baseUnit,
            multiplier: parsed.data.casePackSize,
          },
        });
      }
      return tx.product.findUnique({ where: { id: prod.id }, include: { packageConversions: true } });
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Patch("products/:id")
  async updateProduct(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      name: z.string().min(2).max(160).optional(),
      upc: z.string().max(32).nullable().optional(),
      casePackSize: z.number().int().min(1).nullable().optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.product.findFirst({ where: { id, organizationId: orgId } });
    if (!existing) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Product not found" });

    return this.prisma.product.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.upc !== undefined ? { upc: parsed.data.upc } : {}),
        ...(parsed.data.casePackSize !== undefined ? { casePackSize: parsed.data.casePackSize } : {}),
      },
      include: { packageConversions: true },
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  @Get("inventory/balances")
  async getInventoryBalances(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const locations = await this.prisma.location.findMany({
      where: {
        organizationId: orgId,
        ...(locationId ? { id: locationId } : {}),
        ...(principal.allowedLocationIds !== "ALL" && !locationId ? { id: { in: principal.allowedLocationIds } } : {}),
      },
      orderBy: { code: "asc" },
    });

    const [products, movements, snapshots, rules, counts] = await Promise.all([
      this.prisma.product.findMany({ where: { organizationId: orgId } }),
      this.prisma.inventoryMovement.findMany({
        where: { organizationId: orgId, ...(locationId ? { locationId } : {}) },
      }),
      this.prisma.externalStockSnapshot.findMany({
        where: { organizationId: orgId, ...(locationId ? { locationId } : {}) },
        orderBy: { asOfUtc: "desc" },
      }),
      this.prisma.reorderRule.findMany({
        where: { organizationId: orgId, ...(locationId ? { locationId } : {}) },
      }),
      this.prisma.physicalCount.findMany({
        where: { organizationId: orgId, ...(locationId ? { locationId } : {}) },
        select: { locationId: true, productId: true, countedAtUtc: true },
        orderBy: { countedAtUtc: "desc" },
      }),
    ]);

    const latestOf = (rows: Array<{ occurredAtUtc: Date }>) =>
      rows.reduce<Date | null>((max, r) => (!max || r.occurredAtUtc > max ? r.occurredAtUtc : max), null)?.toISOString() ?? null;

    const balances = [];
    for (const loc of locations) {
      for (const prod of products) {
        const locProdMovements = movements.filter((m) => m.locationId === loc.id && m.productId === prod.id);
        const latestSnapshot = snapshots.find((s) => s.locationId === loc.id && s.productId === prod.id) ?? null;
        const rule = rules.find((r) => r.locationId === loc.id && r.productId === prod.id) ?? null;

        let onHandEaches = "0.0000";
        let authoritativeSource: string = loc.inventoryAuthorityMode;
        let freshnessUtc: string | null = null;

        if (loc.inventoryAuthorityMode === "external_authority") {
          onHandEaches = latestSnapshot
            ? formatDecimalScaled(parseDecimalScaled(latestSnapshot.quantityEaches.toString(), 4), 4)
            : "0.0000";
          freshnessUtc = latestSnapshot ? latestSnapshot.asOfUtc.toISOString() : null;
          authoritativeSource = latestSnapshot ? `external_authority (${latestSnapshot.sourceSystem})` : "external_authority (stale/no snapshot)";
        } else {
          onHandEaches = computeInventoryBalance(locProdMovements.map((m) => m.quantityDeltaEaches.toString()));
          const latestMove = locProdMovements.sort((a, b) => b.occurredAtUtc.getTime() - a.occurredAtUtc.getTime())[0];
          freshnessUtc = latestMove ? latestMove.occurredAtUtc.toISOString() : null;
        }

        const reorder = rule
          ? computeReorderSuggestion({
              onHandEaches,
              minThresholdEaches: rule.minThresholdEaches.toString(),
              targetStockEaches: rule.targetStockEaches.toString(),
            })
          : { shouldReorder: false, suggestedOrderEaches: "0.0000" };

        if (locProdMovements.length > 0 || latestSnapshot || rule) {
          const lastCount = counts.find((c) => c.locationId === loc.id && c.productId === prod.id)?.countedAtUtc ?? null;
          balances.push({
            locationId: loc.id,
            locationCode: loc.code,
            locationName: loc.name,
            casePackSize: prod.casePackSize,
            lastReceivedUtc: latestOf(locProdMovements.filter((m) => m.movementType === "confirmed_receipt")),
            lastSoldUtc: latestOf(locProdMovements.filter((m) => m.movementType === "pos_sale")),
            lastCountedUtc: lastCount ? lastCount.toISOString() : latestOf(locProdMovements.filter((m) => m.movementType === "physical_count_adjustment")),
            inventoryAuthorityMode: loc.inventoryAuthorityMode,
            authoritativeSource,
            freshnessUtc,
            productId: prod.id,
            sku: prod.sku,
            productName: prod.name,
            onHandEaches,
            shouldReorder: reorder.shouldReorder,
            suggestedOrderEaches: reorder.suggestedOrderEaches,
          });
        }
      }
    }

    return balances;
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/receipts")
  async createDraftReceipt(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createReceiptSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const receipt = await this.prisma.$transaction(async (tx) => {
      const rec = await tx.receipt.create({
        data: {
          organizationId: orgId,
          locationId: parsed.data.locationId,
          supplierId: parsed.data.supplierId ?? null,
          referenceNumber: parsed.data.referenceNumber,
          status: "draft",
          notes: parsed.data.notes ?? null,
          createdByUserId: principal.userId,
        },
      });

      for (const line of parsed.data.lines) {
        const prod = await tx.product.findFirst({
          where: { id: line.productId, organizationId: orgId },
          include: { packageConversions: true },
        });
        if (!prod) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Product not found" });

        let multiplier = 1;
        if (line.receivedUnit === "case") {
          const conv = prod.packageConversions.find((c) => c.fromUnit === "case");
          multiplier = conv?.multiplier ?? prod.casePackSize ?? 1;
        }
        const convertedEachQty = convertToBaseEaches(line.receivedQuantity, multiplier);

        await tx.receiptLine.create({
          data: {
            organizationId: orgId,
            receiptId: rec.id,
            productId: prod.id,
            receivedQuantity: line.receivedQuantity,
            receivedUnit: line.receivedUnit,
            convertedEachQty,
            unitCost: line.unitCost ?? null,
          },
        });
      }
      return rec;
    });

    return this.prisma.receipt.findUnique({ where: { id: receipt.id }, include: { lines: true } });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  @Get("inventory/receipts")
  async listReceipts(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.prisma.receipt.findMany({
      where: { organizationId: principal.organizationId!,
        ...(principal.allowedLocationIds === "ALL" ? {} : { locationId: { in: principal.allowedLocationIds } }),
      },
      include: { lines: { include: { product: true } } },
      orderBy: { createdAt: "desc" }, take: 100,
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/receipts/:id/confirm")
  async confirmReceipt(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const orgId = principal.organizationId!;
    const receipt = await this.prisma.receipt.findFirst({
      where: { id, organizationId: orgId },
      include: { lines: true },
    });
    if (!receipt) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Receipt not found" });
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(receipt.locationId)) {
      throw new ForbiddenException("Location denied");
    }
    const location = await this.prisma.location.findUniqueOrThrow({ where: { id: receipt.locationId } });
    if (location.inventoryAuthorityMode !== "businessos_ledger") throw new BadRequestException("Record receiving in the authoritative inventory system");
    if (receipt.status === "confirmed") {
      return { alreadyConfirmed: true, receipt };
    }

    const confirmed = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.receipt.updateMany({
        where: { id: receipt.id, status: "draft" },
        data: { status: "confirmed", confirmedByUserId: principal.userId, confirmedAt: new Date() },
      });

      if (claim.count === 0) return tx.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
      for (const line of receipt.lines) {
        await tx.inventoryMovement.create({
          data: {
            organizationId: orgId,
            locationId: receipt.locationId,
            productId: line.productId,
            movementType: "confirmed_receipt",
            quantityDeltaEaches: line.convertedEachQty,
            sourceType: "receipt",
            sourceId: receipt.id,
            sourceIdempotencyKey: `receipt-confirm-${receipt.id}-${line.id}`,
            note: `Confirmed physical receiving (${line.receivedQuantity} ${line.receivedUnit})`,
            actorUserId: principal.userId,
          },
        });
      }
      return tx.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    });

    return { alreadyConfirmed: false, receipt: confirmed };
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/counts")
  async recordPhysicalCount(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = physicalCountSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const movements = await this.prisma.inventoryMovement.findMany({
      where: { organizationId: orgId, locationId: parsed.data.locationId, productId: parsed.data.productId },
    });
    const expectedStr = computeInventoryBalance(movements.map((m) => m.quantityDeltaEaches.toString()));
    const expectedScaled = parseDecimalScaled(expectedStr, 4);
    const countedScaled = parseDecimalScaled(parsed.data.countedEaches, 4);
    const varianceStr = formatDecimalScaled(countedScaled - expectedScaled, 4);

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.physicalCount.create({
        data: {
          organizationId: orgId,
          locationId: parsed.data.locationId,
          productId: parsed.data.productId,
          expectedEaches: expectedStr,
          countedEaches: parsed.data.countedEaches,
          varianceEaches: varianceStr,
          reason: parsed.data.reason ?? null,
          countedByUserId: principal.userId,
        },
      });

      if (countedScaled !== expectedScaled) {
        await tx.inventoryMovement.create({
          data: {
            organizationId: orgId,
            locationId: parsed.data.locationId,
            productId: parsed.data.productId,
            movementType: "physical_count_adjustment",
            quantityDeltaEaches: varianceStr,
            sourceType: "physical_count",
            sourceId: count.id,
            sourceIdempotencyKey: `physical-count-${count.id}`,
            note: parsed.data.reason ?? "Physical count reconciliation adjustment",
            actorUserId: principal.userId,
          },
        });
      }

      return count;
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/snapshots")
  async recordExternalSnapshot(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = externalSnapshotSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    return this.prisma.externalStockSnapshot.create({
      data: {
        organizationId: orgId,
        locationId: parsed.data.locationId,
        productId: parsed.data.productId,
        quantityEaches: parsed.data.quantityEaches,
        asOfUtc: new Date(parsed.data.asOfUtc),
        sourceSystem: parsed.data.sourceSystem,
      },
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("imports/preview")
  async previewImport(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = previewImportSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const loc = await this.prisma.location.findFirst({
      where: { id: parsed.data.locationId, organizationId: orgId },
    });
    if (!loc) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid location" });

    const products = await this.prisma.product.findMany({ where: { organizationId: orgId } });
    const matchedRows = [];
    const unmatchedSkus: string[] = [];

    for (const row of parsed.data.rows) {
      const prod = products.find((p) => p.sku === row.skuOrUpc || p.upc === row.skuOrUpc);
      if (!prod) {
        unmatchedSkus.push(row.skuOrUpc);
      } else {
        matchedRows.push({ ...row, productId: prod.id, sku: prod.sku });
      }
    }

    return this.prisma.importBatch.create({
      data: {
        organizationId: orgId,
        locationId: loc.id,
        sourceType: parsed.data.sourceType,
        fileName: parsed.data.fileName,
        status: "previewed",
        summary: {
          totalRows: parsed.data.rows.length,
          matchedCount: matchedRows.length,
          unmatchedSkus,
          inventoryAuthorityMode: loc.inventoryAuthorityMode,
          willSubtractLedger: loc.inventoryAuthorityMode === "businessos_ledger",
        } as Prisma.InputJsonValue,
        rawRows: matchedRows as unknown as Prisma.InputJsonValue,
        createdByUserId: principal.userId,
      },
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("imports/:id/commit")
  async commitImport(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const orgId = principal.organizationId!;
    const batch = await this.prisma.importBatch.findFirst({
      where: { id, organizationId: orgId },
      include: { location: true },
    });
    if (!batch) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Import batch not found" });
    if (batch.status === "committed") {
      return { alreadyCommitted: true, postedMovements: 0, skippedDuplicates: 0 };
    }

    const rows = batch.rawRows as Array<{
      providerTransactionId: string;
      lineId: string;
      productId: string;
      quantity: string;
      transactionType: "sale" | "return" | "void";
      eventTimeUtc: string;
    }>;

    if (batch.location.inventoryAuthorityMode === "external_authority") {
      await this.prisma.importBatch.update({
        where: { id: batch.id },
        data: { status: "committed", committedAt: new Date() },
      });
      return {
        alreadyCommitted: false,
        postedMovements: 0,
        skippedDuplicates: 0,
        note: "Location uses external_authority mode; sales recorded for audit without double-subtracting snapshot stock.",
      };
    }

    let postedMovements = 0;
    let skippedDuplicates = 0;

    await this.prisma.$transaction(async (tx) => {
      for (const row of rows) {
        if (row.transactionType === "void") continue;
        const idempKey = `pos-${batch.locationId}-${row.providerTransactionId}-${row.lineId}`;
        const existing = await tx.inventoryMovement.findUnique({
          where: { organizationId_sourceIdempotencyKey: { organizationId: orgId, sourceIdempotencyKey: idempKey } },
        });
        if (existing) {
          skippedDuplicates++;
          continue;
        }
        const qtyScaled = parseDecimalScaled(row.quantity, 4);
        const delta = row.transactionType === "return" ? qtyScaled : -qtyScaled;

        await tx.inventoryMovement.create({
          data: {
            organizationId: orgId,
            locationId: batch.locationId,
            productId: row.productId,
            movementType: row.transactionType === "return" ? "pos_return" : "pos_sale",
            quantityDeltaEaches: formatDecimalScaled(delta, 4),
            sourceType: "pos_import",
            sourceId: batch.id,
            sourceIdempotencyKey: idempKey,
            occurredAtUtc: new Date(row.eventTimeUtc),
            actorUserId: principal.userId,
          },
        });
        postedMovements++;
      }

      await tx.importBatch.update({
        where: { id: batch.id },
        data: { status: "committed", committedAt: new Date() },
      });
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "inventory.import.committed",
      targetType: "import_batch",
      targetId: batch.id,
      correlationId: principal.correlationId,
      metadata: { postedMovements, skippedDuplicates },
    });

    return { alreadyCommitted: false, postedMovements, skippedDuplicates };
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  @Get("inventory/movements")
  async listMovements(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
    @Query("productId") productId?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    return this.prisma.inventoryMovement.findMany({
      where: {
        organizationId: orgId,
        ...(locationId
          ? { locationId }
          : principal.allowedLocationIds !== "ALL"
            ? { locationId: { in: principal.allowedLocationIds } }
            : {}),
        ...(productId ? { productId } : {}),
      },
      include: {
        location: { select: { id: true, code: true, name: true } },
        product: { select: { id: true, sku: true, name: true } },
      },
      orderBy: { occurredAtUtc: "desc" },
      take: 100,
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  @Get("inventory/imports")
  async listImports(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    return this.prisma.importBatch.findMany({
      where: {
        organizationId: orgId,
        ...(locationId
          ? { locationId }
          : principal.allowedLocationIds !== "ALL"
            ? { locationId: { in: principal.allowedLocationIds } }
            : {}),
      },
      include: { location: { select: { id: true, code: true, name: true } } },
      orderBy: { createdAt: "desc" },
      take: 40,
    });
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/adjustments")
  async recordAdjustment(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const schema = z.object({
      locationId: z.string().uuid(),
      productId: z.string().uuid(),
      adjustmentType: z.enum(["shrinkage_damage", "transfer_out", "transfer_in", "compensating_correction"]),
      quantityEaches: z.string().regex(/^-?\d+(?:\.\d{1,4})?$/),
      transferLocationId: z.string().uuid().optional(),
      reason: z.string().min(2).max(400),
      idempotencyKey: z.string().min(3).max(120).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const orgId = principal.organizationId!;
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const loc = await this.prisma.location.findFirst({ where: { id: parsed.data.locationId, organizationId: orgId } });
    if (!loc) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid location" });
    if (loc.inventoryAuthorityMode !== "businessos_ledger") {
      throw new BadRequestException("Manual stock adjustments are blocked for external_authority stores");
    }

    const baseKey = parsed.data.idempotencyKey ?? `adj-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const absScaled = parseDecimalScaled(parsed.data.quantityEaches.replace(/^-/, ""), 4);
    const isNegative =
      parsed.data.adjustmentType === "shrinkage_damage" ||
      parsed.data.adjustmentType === "transfer_out" ||
      parsed.data.quantityEaches.startsWith("-");
    const deltaStr = formatDecimalScaled(isNegative ? -absScaled : absScaled, 4);

    const movement = await this.prisma.$transaction(async (tx) => {
      const m = await tx.inventoryMovement.create({
        data: {
          organizationId: orgId,
          locationId: parsed.data.locationId,
          productId: parsed.data.productId,
          movementType: parsed.data.adjustmentType,
          quantityDeltaEaches: deltaStr,
          sourceType: "manual_adjustment",
          sourceId: baseKey,
          sourceIdempotencyKey: baseKey,
          note: parsed.data.reason,
          actorUserId: principal.userId,
        },
      });

      if (parsed.data.adjustmentType === "transfer_out" && parsed.data.transferLocationId) {
        const dest = await tx.location.findFirst({ where: { id: parsed.data.transferLocationId, organizationId: orgId } });
        if (!dest) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid transfer target" });
        if (dest.inventoryAuthorityMode === "businessos_ledger") {
          await tx.inventoryMovement.create({
            data: {
              organizationId: orgId,
              locationId: dest.id,
              productId: parsed.data.productId,
              movementType: "transfer_in",
              quantityDeltaEaches: formatDecimalScaled(absScaled, 4),
              sourceType: "store_transfer",
              sourceId: m.id,
              sourceIdempotencyKey: `${baseKey}-in`,
              note: `Transfer from ${loc.code}: ${parsed.data.reason}`,
              actorUserId: principal.userId,
            },
          });
        }
      }

      return m;
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "inventory.adjustment.recorded",
      targetType: "inventory_movement",
      targetId: movement.id,
      correlationId: principal.correlationId,
      metadata: { type: parsed.data.adjustmentType, delta: deltaStr, reason: parsed.data.reason },
    });

    return movement;
  }
}
