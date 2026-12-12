import { describe, expect, it } from "vitest";
import type { EffectiveFieldDefinition } from "@businessos/shared";
import {
  computeFuelVariance,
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
