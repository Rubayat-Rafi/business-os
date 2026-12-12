import { describe, expect, it } from "vitest";
import type { EffectiveFieldDefinition } from "@businessos/shared";
import {
  aggregateWorkforceMinutes,
  buildReminderSchedule,
  computeFuelVariance,
  computeInventoryBalance,
  computeReorderSuggestion,
  convertToBaseEaches,
  evaluateTwoStageFuelAudit,
  filterReadableCustomFields,
  validateCustomFieldPayload,
} from "./index.js";

describe("computeFuelVariance", () => {
  it("computes the $200 discrepancy example with exact decimal precision", () => {
    const result = computeFuelVariance({
      deliveredQuantity: "2000",
      expectedUnitPrice: "2.50",
      invoicedQuantity: "2000",
      invoicedUnitPrice: "2.60",
    });

    expect(result.expectedSubtotal).toBe("5000.0000");
    expect(result.invoicedSubtotal).toBe("5200.0000");
    expect(result.priceVariance).toBe("200.0000");
    expect(result.quantityVariance).toBe("0.0000");
    expect(result.totalVariance).toBe("200.0000");
  });

  it("decomposes both price and quantity variances without double-counting", () => {
    const result = computeFuelVariance({
      deliveredQuantity: "2000",
      expectedUnitPrice: "2.50",
      invoicedQuantity: "2100",
      invoicedUnitPrice: "2.60",
    });

    expect(result.expectedSubtotal).toBe("5000.0000");
    expect(result.invoicedSubtotal).toBe("5460.0000");
    expect(result.priceVariance).toBe("210.0000");
    expect(result.quantityVariance).toBe("250.0000");
    expect(result.totalVariance).toBe("460.0000");
  });
});

describe("custom field validation and field-level permissions", () => {
  const sampleFields: EffectiveFieldDefinition[] = [
    {
      id: "1",
      stableFieldKey: "fld_truck_number",
      moduleKey: "fuel_delivery",
      scopeType: "organization",
      organizationId: "org-1",
      locationId: null,
      targetRole: null,
      label: "Truck number",
      fieldType: "text",
      required: true,
      defaultValue: null,
      validationRules: { maxLength: 20 },
      options: null,
      displayOrder: 1,
      isArchived: false,
      version: 1,
      permissions: { canView: true, canEdit: true, canExport: true, canAiAccess: true },
    },
    {
      id: "2",
      stableFieldKey: "fld_audit_margin_note",
      moduleKey: "fuel_delivery",
      scopeType: "organization",
      organizationId: "org-1",
      locationId: null,
      targetRole: null,
      label: "Audit margin note",
      fieldType: "text",
      required: false,
      defaultValue: null,
      validationRules: {},
      options: null,
      displayOrder: 2,
      isArchived: false,
      version: 1,
      permissions: { canView: true, canEdit: false, canExport: false, canAiAccess: false },
    },
  ];

  it("validates valid custom field payloads and rejects unknown keys or uneditable fields", () => {
    const ok = validateCustomFieldPayload(sampleFields, { fld_truck_number: "TR-104" });
    expect(ok.valid).toBe(true);
    expect(ok.normalized).toEqual({ fld_truck_number: "TR-104" });

    const forbiddenWrite = validateCustomFieldPayload(sampleFields, {
      fld_truck_number: "TR-104",
      fld_audit_margin_note: "hacked",
    });
    expect(forbiddenWrite.valid).toBe(false);
    expect(forbiddenWrite.errors[0]?.fieldKey).toBe("fld_audit_margin_note");

    const unknownKey = validateCustomFieldPayload(sampleFields, {
      fld_truck_number: "TR-104",
      fld_nonexistent: "abc",
    });
    expect(unknownKey.valid).toBe(false);
  });

  it("strips unexportable fields during export projection", () => {
    const stored = { fld_truck_number: "TR-104", fld_audit_margin_note: "internal-only" };
    expect(filterReadableCustomFields(sampleFields, stored, "view")).toEqual(stored);
    expect(filterReadableCustomFields(sampleFields, stored, "export")).toEqual({
      fld_truck_number: "TR-104",
    });
  });
});

describe("evaluateTwoStageFuelAudit", () => {
  it("flags quote variance in Stage 1 and avoids double counting in Stage 2", () => {
    const stage1 = evaluateTwoStageFuelAudit({
      deliveredQuantity: "2000",
      contractExpectedPrice: "2.50",
      quotedUnitPrice: "2.55",
      invoicedQuantity: null,
      invoicedUnitPrice: null,
    });
    expect(stage1.status).toBe("flagged_unverified");
    expect(stage1.quoteVarianceAmount).toBe("100.0000");

    const stage2 = evaluateTwoStageFuelAudit({
      deliveredQuantity: "2000",
      contractExpectedPrice: "2.50",
      quotedUnitPrice: "2.55",
      invoicedQuantity: "2000",
      invoicedUnitPrice: "2.60",
    });
    expect(stage2.status).toBe("discrepancy_verified");
    expect(stage2.quoteVarianceAmount).toBe("100.0000");
    expect(stage2.priceVarianceAmount).toBe("200.0000");
    expect(stage2.verifiedDiscrepancyAmount).toBe("200.0000");
  });

  it("handles missing price/delivery safely without inventing discrepancy", () => {
    const noPrice = evaluateTwoStageFuelAudit({
      deliveredQuantity: "2000",
      contractExpectedPrice: null,
      quotedUnitPrice: null,
      invoicedQuantity: null,
      invoicedUnitPrice: null,
    });
    expect(noPrice.status).toBe("awaiting_price");

    const noDelivery = evaluateTwoStageFuelAudit({
      deliveredQuantity: null,
      contractExpectedPrice: "2.50",
      quotedUnitPrice: null,
      invoicedQuantity: "2000",
      invoicedUnitPrice: "2.60",
    });
    expect(noDelivery.status).toBe("awaiting_delivery");
    expect(noDelivery.verifiedDiscrepancyAmount).toBe("0.0000");
  });
});

describe("obligations, inventory, and workforce rules", () => {
  it("builds deduplicated reminder schedules and never invents deadlines for missing dates", () => {
    expect(buildReminderSchedule({ obligationId: "ob-1", targetDateUtc: null, offsetsDays: [30, 7] })).toEqual([]);
    const schedule = buildReminderSchedule({
      obligationId: "ob-1",
      targetDateUtc: new Date("2027-03-01T00:00:00.000Z"),
      offsetsDays: [30, 7],
    });
    expect(schedule).toHaveLength(2);
    expect(schedule[0]!.dedupeKey).toBe("ob-1:2027-03-01:30:in_app");
  });

  it("converts cases to eaches and computes inventory balance & reorder suggestions", () => {
    const eaches = convertToBaseEaches("10", 24);
    expect(eaches).toBe("240.0000");
    const balance = computeInventoryBalance(["240.0000", "-45.0000", "5.0000"]);
    expect(balance).toBe("200.0000");
    const reorder = computeReorderSuggestion({
      onHandEaches: "18.0000",
      minThresholdEaches: "24.0000",
      targetStockEaches: "96.0000",
    });
    expect(reorder.shouldReorder).toBe(true);
    expect(reorder.suggestedOrderEaches).toBe("78.0000");
  });

  it("calculates overnight shifts with breaks and flags missed checkouts", () => {
    const overnight = aggregateWorkforceMinutes([
      { id: "1", eventType: "clock_in", eventTimeUtc: new Date("2026-12-10T22:00:00.000Z") },
      { id: "2", eventType: "break_start", eventTimeUtc: new Date("2026-12-11T02:00:00.000Z") },
      { id: "3", eventType: "break_end", eventTimeUtc: new Date("2026-12-11T02:30:00.000Z") },
      { id: "4", eventType: "clock_out", eventTimeUtc: new Date("2026-12-11T06:00:00.000Z") },
    ]);
    expect(overnight.workedMinutes).toBe(450);
    expect(overnight.breakMinutes).toBe(30);
    expect(overnight.hasMissedCheckout).toBe(false);

    const missed = aggregateWorkforceMinutes([
      { id: "1", eventType: "clock_in", eventTimeUtc: new Date("2026-12-11T08:00:00.000Z") },
    ]);
    expect(missed.hasMissedCheckout).toBe(true);
  });
});
