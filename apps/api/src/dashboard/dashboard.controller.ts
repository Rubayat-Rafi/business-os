import { Controller, ForbiddenException, Get, Inject, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { computeInventoryBalance, formatDecimalScaled, parseDecimalScaled } from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { PrismaService } from "../prisma/prisma.service.js";



const OBLIGATION_STATE: Record<string, string> = { overdue: "overdue", due: "due soon", draft: "needs a date" };

function parseDateBound(raw: string | undefined, endOfDay: boolean): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const iso = `${raw.trim()}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

@ApiTags("Exception-First Owner Dashboard")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("dashboard")
export class DashboardController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get("overview")
  async getOverview(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "Location access denied",
      });
    }

    const fromDate = parseDateBound(from, false);
    const toDate = parseDateBound(to, true);
    const dateRangeFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : null;

    const locationWhere = locationId
      ? { id: locationId, organizationId: orgId }
      : principal.allowedLocationIds === "ALL"
        ? { organizationId: orgId }
        : { organizationId: orgId, id: { in: principal.allowedLocationIds } };

    const locations = await this.prisma.location.findMany({
      where: locationWhere,
      orderBy: { code: "asc" },
    });
    const scopedLocIds = locations.map((l) => l.id);

    const obligationScopeWhere = locationId
      ? { locationId }
      : { OR: [{ locationId: { in: scopedLocIds } }, { locationId: null }] };

    const [obligations, reconciliations, movements, rules, snapshots, tasks, connections, recentAttendance, awaitingInvoice, inboxPending] =
      await Promise.all([
        this.prisma.obligation.findMany({
          where: {
            organizationId: orgId,
            status: { in: ["draft", "upcoming", "due", "overdue"] },
            AND: [
              obligationScopeWhere,
              ...(dateRangeFilter
                ? [
                    {
                      OR: [
                        { dueDate: dateRangeFilter },
                        { dueDate: null, expiryDate: dateRangeFilter },
                        { dueDate: null, expiryDate: null, createdAt: dateRangeFilter },
                      ],
                    },
                  ]
                : []),
            ],
          },
          orderBy: [{ dueDate: "asc" }, { expiryDate: "asc" }],
        }),
        this.prisma.fuelReconciliation.findMany({
          where: {
            organizationId: orgId,
            locationId: { in: scopedLocIds },
            ...(dateRangeFilter ? { createdAt: dateRangeFilter } : {}),
          },
          orderBy: { createdAt: "desc" },
        }),
        this.prisma.inventoryMovement.findMany({
          where: { organizationId: orgId, locationId: { in: scopedLocIds } },
        }),
        this.prisma.reorderRule.findMany({
          where: { organizationId: orgId, locationId: { in: scopedLocIds } },
          include: { product: { select: { sku: true, name: true } } },
        }),
        this.prisma.externalStockSnapshot.findMany({
          where: { organizationId: orgId, locationId: { in: scopedLocIds } },
          orderBy: { asOfUtc: "desc" },
        }),
        this.prisma.taskItem.findMany({
          where: {
            organizationId: orgId,
            status: { in: ["open", "in_progress"] },
            ...(locationId ? { locationId } : { OR: [{ locationId: { in: scopedLocIds } }, { locationId: null }] }),
          },
          orderBy: [{ severity: "asc" }, { createdAt: "desc" }],
          take: 25,
        }),
        this.prisma.integrationConnection.findMany({
          where: { organizationId: orgId },
        }),
        this.prisma.attendanceEvent.findMany({
          where: { organizationId: orgId, locationId: { in: scopedLocIds } },
          orderBy: { eventTimeUtc: "desc" },
        }),
        this.prisma.fuelDelivery.count({
          where: {
            organizationId: orgId,
            locationId: { in: scopedLocIds },
            status: "awaiting_invoice",
            ...(dateRangeFilter ? { deliveryTimestamp: dateRangeFilter } : {}),
          },
        }),
        this.prisma.reviewTask.count({
          where: {
            organizationId: orgId,
            status: "pending_review",
            ...(dateRangeFilter ? { createdAt: dateRangeFilter } : {}),
          },
        }),
      ]);

    const flaggedFuel = reconciliations.filter((r) =>
      ["flagged_unverified", "discrepancy_verified", "disputed", "credit_requested"].includes(r.status),
    );
    let potentialExposureScaled = 0n;
    let verifiedDiscrepancyScaled = 0n;
    let recoveredCreditScaled = 0n;
    for (const r of reconciliations) {
      potentialExposureScaled += parseDecimalScaled(r.potentialExposureAmount.toString(), 4);
      verifiedDiscrepancyScaled += parseDecimalScaled(r.verifiedDiscrepancyAmount.toString(), 4);
      recoveredCreditScaled += parseDecimalScaled(r.recoveredCreditAmount.toString(), 4);
    }

    const lowStockItems: Array<{ locationId: string; locationCode: string; sku: string; name: string; onHand: string }> = [];
    for (const rule of rules) {
      const loc = locations.find((l) => l.id === rule.locationId);
      if (!loc) continue;
      let onHand = "0.0000";
      if (loc.inventoryAuthorityMode === "external_authority") {
        const snap = snapshots.find((s) => s.locationId === loc.id && s.productId === rule.productId);
        onHand = snap ? snap.quantityEaches.toString() : "0.0000";
      } else {
        const deltas = movements
          .filter((m) => m.locationId === loc.id && m.productId === rule.productId)
          .map((m) => m.quantityDeltaEaches.toString());
        onHand = computeInventoryBalance(deltas);
      }
      if (parseDecimalScaled(onHand, 4) <= parseDecimalScaled(rule.minThresholdEaches.toString(), 4)) {
        lowStockItems.push({
          locationId: loc.id,
          locationCode: loc.code,
          sku: rule.product.sku,
          name: rule.product.name,
          onHand,
        });
      }
    }

    const latestByEmployee = new Map<string, string>();
    for (const ev of recentAttendance) {
      if (!latestByEmployee.has(ev.employeeId)) {
        latestByEmployee.set(ev.employeeId, ev.eventType);
      }
    }
    let onDutyCount = 0;
    for (const type of latestByEmployee.values()) {
      if (type !== "clock_out") onDutyCount++;
    }

    const latestSync = connections
      .map((c) => c.lastSyncAt)
      .filter((d): d is Date => Boolean(d))
      .sort((a, b) => b.getTime() - a.getTime())[0];

    const requiresAttention = [
      ...obligations
        .filter((o) => o.status === "overdue" || o.status === "due" || o.status === "draft")
        .map((o) => {
          const loc = locations.find((l) => l.id === o.locationId);
          return {
            moduleKey: "document",
            targetType: "obligation",
            targetId: o.id,
            locationId: o.locationId,
            locationCode: loc?.code ?? "ORG",
            severity: o.status === "overdue" ? "high" : "medium",
            title: `${o.title} ${OBLIGATION_STATE[o.status] ?? o.status}`,
          };
        }),
      ...lowStockItems.map((ls) => ({
        moduleKey: "inventory_product",
        targetType: "inventory_balance",
        targetId: `${ls.locationId}:${ls.sku}`,
        locationId: ls.locationId,
        locationCode: ls.locationCode,
        severity: "medium",
        title: `Low stock: ${ls.name}, ${Number(ls.onHand).toLocaleString("en-US")} left`,
      })),
      // A fuel check also opens a task for the same record. Show each record once.
      ...tasks.filter((t) => !flaggedFuel.some((r) => r.id === t.targetId)).map((t) => ({
        moduleKey: t.moduleKey,
        targetType: t.targetType,
        targetId: t.targetId,
        locationId: t.locationId,
        locationCode: locations.find((l) => l.id === t.locationId)?.code ?? "ORG",
        severity: t.severity,
        title: t.title,
      })),
    ];

    const storeComparison = locations.map((loc) => ({
      locationId: loc.id,
      code: loc.code,
      name: loc.name,
      inventoryAuthorityMode: loc.inventoryAuthorityMode,
      openObligations: obligations.filter((o) => o.locationId === loc.id).length,
      fuelFlags: flaggedFuel.filter((r) => r.locationId === loc.id).length,
      lowStockCount: lowStockItems.filter((ls) => ls.locationId === loc.id).length,
    }));

    return {
      calculatedAtUtc: new Date().toISOString(),
      currency: "USD",
      kpis: {
        billsAndRenewalsDue: obligations.filter((o) => o.status === "due" || o.status === "overdue").length,
        draftObligationsCount: obligations.filter((o) => o.status === "draft").length,
        fuelFlagsCount: flaggedFuel.length,
        fuelPotentialExposure: formatDecimalScaled(potentialExposureScaled, 4),
        fuelVerifiedDiscrepancy: formatDecimalScaled(verifiedDiscrepancyScaled, 4),
        fuelRecoveredCredit: formatDecimalScaled(recoveredCreditScaled, 4),
        lowStockCount: lowStockItems.length,
        fuelAwaitingInvoiceCount: awaitingInvoice,
        inboxPendingCount: inboxPending,
        onDutyCount,
        lastIntegrationSyncUtc: latestSync ? latestSync.toISOString() : null,
      },
      requiresAttention,
      storeComparison,
    };
  }
}
