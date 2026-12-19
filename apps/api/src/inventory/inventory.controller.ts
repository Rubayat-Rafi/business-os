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
import { extractOcrStructuredData, readDocument } from "@businessos/integrations";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { buildBarcodeCandidates, lookupExternalUpc, normalizeUpc } from "./upc-lookup.js";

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

  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  @Get("inventory/scan/:code")
  async scanProduct(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("code") rawCode: string,
    @Query("locationId") locationId?: string,
    @Query("lookupExternal") lookupExternal?: string,
  ) {
    const { trimmed: code, digits, candidates } = buildBarcodeCandidates(rawCode);
    if (!code || code.length > 64) {
      throw new BadRequestException("Enter a valid barcode, UPC, or SKU");
    }

    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const prod = await this.prisma.product.findFirst({
      where: {
        organizationId: orgId,
        OR: [
          { upc: { in: candidates, mode: "insensitive" } },
          { sku: { in: candidates, mode: "insensitive" } },
        ],
      },
      include: { packageConversions: true },
    });

    if (!prod) {
      const externalSuggestion =
        lookupExternal !== "false" && /^\d{8,14}$/.test(digits) ? await lookupExternalUpc(digits) : null;
      return {
        found: false,
        scannedCode: code,
        normalizedDigits: digits || null,
        product: null,
        totalOnHandEaches: "0.0000",
        balances: [],
        recentMovements: [],
        recentReceipts: [],
        externalSuggestion,
      };
    }

    const locationWhere: Prisma.LocationWhereInput = {
      organizationId: orgId,
      ...(locationId ? { id: locationId } : {}),
      ...(principal.allowedLocationIds !== "ALL" && !locationId ? { id: { in: principal.allowedLocationIds } } : {}),
    };

    const [locations, movements, snapshots, rules, counts, receiptLines] = await Promise.all([
      this.prisma.location.findMany({ where: locationWhere, orderBy: { code: "asc" } }),
      this.prisma.inventoryMovement.findMany({
        where: {
          organizationId: orgId,
          productId: prod.id,
          ...(locationId
            ? { locationId }
            : principal.allowedLocationIds !== "ALL"
              ? { locationId: { in: principal.allowedLocationIds } }
              : {}),
        },
        include: { location: { select: { id: true, code: true, name: true } } },
        orderBy: { occurredAtUtc: "desc" },
      }),
      this.prisma.externalStockSnapshot.findMany({
        where: {
          organizationId: orgId,
          productId: prod.id,
          ...(locationId ? { locationId } : {}),
        },
        orderBy: { asOfUtc: "desc" },
      }),
      this.prisma.reorderRule.findMany({
        where: {
          organizationId: orgId,
          productId: prod.id,
          ...(locationId ? { locationId } : {}),
        },
      }),
      this.prisma.physicalCount.findMany({
        where: {
          organizationId: orgId,
          productId: prod.id,
          ...(locationId ? { locationId } : {}),
        },
        select: { locationId: true, productId: true, countedAtUtc: true },
        orderBy: { countedAtUtc: "desc" },
      }),
      this.prisma.receiptLine.findMany({
        where: {
          organizationId: orgId,
          productId: prod.id,
          receipt: {
            ...(locationId
              ? { locationId }
              : principal.allowedLocationIds !== "ALL"
                ? { locationId: { in: principal.allowedLocationIds } }
                : {}),
          },
        },
        include: {
          receipt: {
            select: {
              id: true,
              referenceNumber: true,
              status: true,
              createdAt: true,
              location: { select: { id: true, code: true, name: true } },
            },
          },
        },
        orderBy: { receipt: { createdAt: "desc" } },
        take: 8,
      }),
    ]);

    const latestOf = (rows: Array<{ occurredAtUtc: Date }>) =>
      rows.reduce<Date | null>((max, r) => (!max || r.occurredAtUtc > max ? r.occurredAtUtc : max), null)?.toISOString() ?? null;

    let totalScaled = 0n;
    const balances = locations.map((loc) => {
      const locMovements = movements.filter((m) => m.locationId === loc.id);
      const latestSnapshot = snapshots.find((s) => s.locationId === loc.id) ?? null;
      const rule = rules.find((r) => r.locationId === loc.id) ?? null;

      let onHandEaches = "0.0000";
      let authoritativeSource: string = loc.inventoryAuthorityMode;
      let freshnessUtc: string | null = null;

      if (loc.inventoryAuthorityMode === "external_authority") {
        onHandEaches = latestSnapshot
          ? formatDecimalScaled(parseDecimalScaled(latestSnapshot.quantityEaches.toString(), 4), 4)
          : "0.0000";
        freshnessUtc = latestSnapshot ? latestSnapshot.asOfUtc.toISOString() : null;
        authoritativeSource = latestSnapshot
          ? `external_authority (${latestSnapshot.sourceSystem})`
          : "external_authority (stale/no snapshot)";
      } else {
        onHandEaches = computeInventoryBalance(locMovements.map((m) => m.quantityDeltaEaches.toString()));
        const latestMove = locMovements[0];
        freshnessUtc = latestMove ? latestMove.occurredAtUtc.toISOString() : null;
      }

      totalScaled += parseDecimalScaled(onHandEaches, 4);

      const reorder = rule
        ? computeReorderSuggestion({
            onHandEaches,
            minThresholdEaches: rule.minThresholdEaches.toString(),
            targetStockEaches: rule.targetStockEaches.toString(),
          })
        : { shouldReorder: false, suggestedOrderEaches: "0.0000" };

      const lastCount = counts.find((c) => c.locationId === loc.id)?.countedAtUtc ?? null;

      return {
        locationId: loc.id,
        locationCode: loc.code,
        locationName: loc.name,
        inventoryAuthorityMode: loc.inventoryAuthorityMode,
        authoritativeSource,
        freshnessUtc,
        onHandEaches,
        shouldReorder: reorder.shouldReorder,
        suggestedOrderEaches: reorder.suggestedOrderEaches,
        lastReceivedUtc: latestOf(locMovements.filter((m) => m.movementType === "confirmed_receipt")),
        lastSoldUtc: latestOf(locMovements.filter((m) => m.movementType === "pos_sale")),
        lastCountedUtc: lastCount
          ? lastCount.toISOString()
          : latestOf(locMovements.filter((m) => m.movementType === "physical_count_adjustment")),
      };
    });

    return {
      found: true,
      scannedCode: code,
      normalizedDigits: digits || null,
      product: {
        id: prod.id,
        sku: prod.sku,
        upc: prod.upc,
        name: prod.name,
        baseUnit: prod.baseUnit,
        casePackSize: prod.casePackSize,
        customFields: prod.customFields,
        packageConversions: prod.packageConversions,
        createdAt: prod.createdAt,
        updatedAt: prod.updatedAt,
      },
      totalOnHandEaches: formatDecimalScaled(totalScaled, 4),
      balances,
      recentMovements: movements.slice(0, 15).map((m) => ({
        id: m.id,
        movementType: m.movementType,
        quantityDeltaEaches: m.quantityDeltaEaches.toString(),
        note: m.note,
        occurredAtUtc: m.occurredAtUtc,
        location: m.location,
      })),
      recentReceipts: receiptLines.map((rl) => ({
        id: rl.id,
        receiptId: rl.receipt.id,
        referenceNumber: rl.receipt.referenceNumber,
        status: rl.receipt.status,
        createdAt: rl.receipt.createdAt,
        location: rl.receipt.location,
        receivedQuantity: rl.receivedQuantity.toString(),
        receivedUnit: rl.receivedUnit,
        unitCost: rl.unitCost ? rl.unitCost.toString() : null,
      })),
      externalSuggestion: null,
    };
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
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    const where = {
      organizationId: orgId,
      ...(locationId
        ? { locationId }
        : principal.allowedLocationIds !== "ALL"
          ? { locationId: { in: principal.allowedLocationIds } }
          : {}),
      ...(productId ? { productId } : {}),
    };
    const include = {
      location: { select: { id: true, code: true, name: true } },
      product: { select: { id: true, sku: true, name: true } },
    };

    if (page === undefined) {
      return this.prisma.inventoryMovement.findMany({
        where,
        include,
        orderBy: { occurredAtUtc: "desc" },
        take: 100,
      });
    }

    const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
    const sizeNum = Math.min(100, Math.max(1, Number.parseInt(pageSize ?? "15", 10) || 15));
    const [items, total] = await Promise.all([
      this.prisma.inventoryMovement.findMany({
        where,
        include,
        orderBy: { occurredAtUtc: "desc" },
        skip: (pageNum - 1) * sizeNum,
        take: sizeNum,
      }),
      this.prisma.inventoryMovement.count({ where }),
    ]);

    return { items, total, page: pageNum, pageSize: sizeNum };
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

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/import-invoice-preview")
  async previewInvoiceProducts(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const schema = z.object({
      fileName: z.string().min(1).max(160),
      mimeType: z.string().min(3).max(100).default("application/pdf"),
      contentBase64: z.string().min(1),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const rawBase64 = parsed.data.contentBase64.includes(",")
      ? parsed.data.contentBase64.slice(parsed.data.contentBase64.indexOf(",") + 1)
      : parsed.data.contentBase64;
    const bytes = Buffer.from(rawBase64, "base64");
    if (bytes.length === 0 || bytes.length > 15 * 1024 * 1024) {
      throw new BadRequestException("File must be between 1 byte and 15 MB.");
    }

    const reading = await readDocument({
      bytes,
      mimeType: parsed.data.mimeType,
      fileName: parsed.data.fileName,
      maxOcrPages: 40,
    });
    const structured = extractOcrStructuredData(reading);
    const vendor = structured.vendor?.trim() || null;

    const existingProducts = await this.prisma.product.findMany({
      where: { organizationId: principal.organizationId! },
      select: { id: true, sku: true, upc: true },
    });
    const bySku = new Map<string, string>();
    const byUpc = new Map<string, string>();
    for (const p of existingProducts) {
      bySku.set(p.sku.toLowerCase(), p.id);
      if (p.upc) {
        for (const c of buildBarcodeCandidates(p.upc).candidates) {
          byUpc.set(c.toLowerCase(), p.id);
        }
      }
    }

    const grouped = new Map<
      string,
      {
        key: string;
        sku: string;
        upc: string | null;
        name: string;
        size: string | null;
        casePackSize: number | null;
        totalCases: number;
        casePrice: string | null;
        bottleCost: string | null;
        vendor: string | null;
        occurrences: number;
        existingProductId: string | null;
      }
    >();

    for (const row of structured.lineItems) {
      const rawCode = row.code?.trim() ?? "";
      const rawUpc = row.upc?.trim() ?? "";
      const canonicalUpc = normalizeUpc(rawUpc) ?? normalizeUpc(rawCode);
      const sku = (rawCode || canonicalUpc || "").trim();
      const name = (row.description?.trim() || sku).slice(0, 160);
      if (!sku && !canonicalUpc) continue;
      if (!name) continue;

      const key = canonicalUpc ? `upc:${canonicalUpc}` : `sku:${sku.toLowerCase()}`;
      const qtyNum = Number(String(row.quantity ?? "").replace(/,/g, ""));
      const validQty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 1;
      const packNum = Number(String(row.casePackSize ?? "").replace(/[^0-9]/g, ""));
      const packSize = Number.isInteger(packNum) && packNum >= 1 && packNum <= 500 ? packNum : null;
      const bottleCost = row.bottleCost && /^\d+(?:\.\d{1,4})?$/.test(row.bottleCost.trim()) ? row.bottleCost.trim() : null;
      const casePrice = row.unitPrice && /^\d+(?:\.\d{1,4})?$/.test(row.unitPrice.trim()) ? row.unitPrice.trim() : null;
      const size = row.size?.trim() || null;

      let existingProductId: string | null = null;
      if (canonicalUpc) {
        for (const c of buildBarcodeCandidates(canonicalUpc).candidates) {
          const hit = byUpc.get(c.toLowerCase());
          if (hit) {
            existingProductId = hit;
            break;
          }
        }
      }
      if (!existingProductId && sku) {
        existingProductId = bySku.get(sku.toLowerCase()) ?? null;
      }

      const prev = grouped.get(key);
      if (!prev) {
        grouped.set(key, {
          key,
          sku: sku || canonicalUpc!,
          upc: canonicalUpc,
          name,
          size,
          casePackSize: packSize,
          totalCases: Number(validQty.toFixed(4)),
          casePrice,
          bottleCost,
          vendor,
          occurrences: 1,
          existingProductId,
        });
      } else {
        prev.totalCases = Number((prev.totalCases + validQty).toFixed(4));
        prev.occurrences += 1;
        if (!prev.size && size) prev.size = size;
        if ((!prev.casePackSize || prev.casePackSize <= 1) && packSize) prev.casePackSize = packSize;
        if (bottleCost) prev.bottleCost = bottleCost;
        if (casePrice) prev.casePrice = casePrice;
      }
    }

    return {
      fileName: parsed.data.fileName,
      pages: reading.pages,
      vendor,
      rowCount: structured.lineItems.length,
      items: Array.from(grouped.values()),
      warnings: reading.warnings,
    };
  }

  @RequirePermissions(PERMISSIONS.INVENTORY_WRITE)
  @Post("inventory/import-products")
  async importProducts(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const itemSchema = z.object({
      sku: z.string().min(1).max(64),
      upc: z.string().max(32).nullable().optional(),
      name: z.string().min(1).max(160),
      baseUnit: z.string().min(1).max(32).default("each"),
      casePackSize: z.number().int().min(1).max(500).nullable().optional(),
      size: z.string().max(40).nullable().optional(),
      casePrice: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
      bottleCost: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
      vendor: z.string().max(160).nullable().optional(),
      receiveCases: z.number().positive().max(100000).nullable().optional(),
    });
    const schema = z.object({
      items: z.array(itemSchema).min(1).max(500),
      locationId: z.string().uuid().optional(),
      createReceipt: z.boolean().default(false),
      confirmReceipt: z.boolean().default(false),
      referenceNumber: z.string().min(2).max(80).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const orgId = principal.organizationId!;
    if (parsed.data.createReceipt) {
      if (!parsed.data.locationId) {
        throw new BadRequestException("Pick a store to receive the imported products.");
      }
      if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      let createdCount = 0;
      let updatedCount = 0;
      const savedProducts: Array<{ id: string; sku: string; upc: string | null; name: string }> = [];
      const receiptPrep: Array<{ productId: string; qty: string; converted: string; unitCost: string | null }> = [];

      for (const item of parsed.data.items) {
        const canonicalUpc = item.upc ? normalizeUpc(item.upc) : null;
        const upcCandidates = canonicalUpc ? buildBarcodeCandidates(canonicalUpc).candidates : [];
        const packSize = item.casePackSize ?? null;

        const meta: Record<string, string> = {};
        if (item.size?.trim()) meta.size = item.size.trim();
        if (item.vendor?.trim()) meta.vendor = item.vendor.trim();
        if (item.bottleCost?.trim()) meta.netBottleCost = item.bottleCost.trim();
        if (item.casePrice?.trim()) meta.casePrice = item.casePrice.trim();

        let existing = await tx.product.findFirst({
          where: {
            organizationId: orgId,
            OR: [
              { sku: item.sku.trim() },
              ...(upcCandidates.length > 0 ? [{ upc: { in: upcCandidates, mode: "insensitive" as const } }] : []),
            ],
          },
          include: { packageConversions: true },
        });

        if (!existing) {
          existing = await tx.product.create({
            data: {
              organizationId: orgId,
              sku: item.sku.trim().slice(0, 64),
              upc: canonicalUpc,
              name: item.name.trim().slice(0, 160),
              baseUnit: item.baseUnit.trim() || "each",
              casePackSize: packSize,
              customFields: meta as Prisma.InputJsonValue,
            },
            include: { packageConversions: true },
          });
          if (packSize && packSize > 1) {
            await tx.packageConversion.create({
              data: {
                organizationId: orgId,
                productId: existing.id,
                fromUnit: "case",
                toUnit: existing.baseUnit,
                multiplier: packSize,
              },
            });
          }
          createdCount += 1;
        } else {
          const currentCustom =
            existing.customFields && typeof existing.customFields === "object" && !Array.isArray(existing.customFields)
              ? (existing.customFields as Record<string, unknown>)
              : {};
          const mergedCustom = { ...currentCustom, ...meta };
          const nextPack = packSize && (!existing.casePackSize || existing.casePackSize <= 1 || packSize > 1) ? packSize : existing.casePackSize;
          existing = await tx.product.update({
            where: { id: existing.id },
            data: {
              name: item.name.trim().slice(0, 160),
              upc: canonicalUpc ?? existing.upc,
              casePackSize: nextPack,
              customFields: mergedCustom as Prisma.InputJsonValue,
            },
            include: { packageConversions: true },
          });
          if (packSize && packSize > 1) {
            const conv = existing.packageConversions.find((c) => c.fromUnit === "case" && c.toUnit === existing!.baseUnit);
            if (!conv) {
              await tx.packageConversion.create({
                data: {
                  organizationId: orgId,
                  productId: existing.id,
                  fromUnit: "case",
                  toUnit: existing.baseUnit,
                  multiplier: packSize,
                },
              });
            } else if (conv.multiplier !== packSize) {
              await tx.packageConversion.update({
                where: { id: conv.id },
                data: { multiplier: packSize },
              });
            }
          }
          updatedCount += 1;
        }

        savedProducts.push({ id: existing.id, sku: existing.sku, upc: existing.upc, name: existing.name });

        if (parsed.data.createReceipt && item.receiveCases && item.receiveCases > 0) {
          const mult = packSize ?? existing.casePackSize ?? 1;
          const qtyStr = item.receiveCases.toFixed(4).replace(/\.?0+$/, "") || "1";
          const converted = convertToBaseEaches(qtyStr, mult);
          receiptPrep.push({
            productId: existing.id,
            qty: qtyStr,
            converted,
            unitCost: item.bottleCost?.trim() || item.casePrice?.trim() || null,
          });
        }
      }

      let receiptId: string | null = null;
      let confirmed = false;

      if (parsed.data.createReceipt && parsed.data.locationId && receiptPrep.length > 0) {
        const refNum = parsed.data.referenceNumber?.trim() || `INV-IMP-${Date.now()}`;
        const receipt = await tx.receipt.create({
          data: {
            organizationId: orgId,
            locationId: parsed.data.locationId,
            referenceNumber: refNum,
            status: parsed.data.confirmReceipt ? "confirmed" : "draft",
            ...(parsed.data.confirmReceipt ? { confirmedByUserId: principal.userId, confirmedAt: new Date(), receivedAt: new Date() } : {}),
            createdByUserId: principal.userId,
            notes: "Imported from distributor invoice PDF",
          },
        });
        receiptId = receipt.id;

        for (const line of receiptPrep) {
          const createdLine = await tx.receiptLine.create({
            data: {
              organizationId: orgId,
              receiptId: receipt.id,
              productId: line.productId,
              receivedQuantity: line.qty,
              receivedUnit: "case",
              convertedEachQty: line.converted,
              ...(line.unitCost ? { unitCost: line.unitCost } : {}),
            },
          });
          if (parsed.data.confirmReceipt) {
            await tx.inventoryMovement.create({
              data: {
                organizationId: orgId,
                locationId: parsed.data.locationId,
                productId: line.productId,
                movementType: "confirmed_receipt",
                quantityDeltaEaches: line.converted,
                sourceType: "receipt_line",
                sourceId: createdLine.id,
                sourceIdempotencyKey: `receipt-line:${createdLine.id}`,
                note: `Confirmed invoice import ${refNum}`,
                actorUserId: principal.userId,
              },
            });
          }
        }
        confirmed = parsed.data.confirmReceipt;
      }

      return { createdCount, updatedCount, receiptId, confirmed, products: savedProducts };
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "inventory.invoice_products.imported",
      targetType: "product_import",
      targetId: result.receiptId ?? orgId,
      correlationId: principal.correlationId,
      metadata: {
        createdCount: result.createdCount,
        updatedCount: result.updatedCount,
        receiptId: result.receiptId,
        confirmed: result.confirmed,
      },
    });

    return result;
  }
}
