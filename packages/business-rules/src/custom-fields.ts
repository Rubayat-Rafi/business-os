import type { EffectiveFieldDefinition } from "@businessos/shared";
import { parseDecimalScaled } from "./decimal.js";

export interface CustomFieldValidationError {
  fieldKey: string;
  message: string;
}

export interface CustomFieldValidationResult {
  valid: boolean;
  normalized: Record<string, unknown>;
  errors: CustomFieldValidationError[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function validateSingleValue(
  field: EffectiveFieldDefinition,
  rawValue: unknown,
): { ok: true; value: unknown } | { ok: false; message: string } {
  const rules = (field.validationRules ?? {}) as {
    minLength?: number;
    maxLength?: number;
    min?: number;
    max?: number;
    pattern?: string;
  };

  switch (field.fieldType) {
    case "text":
    case "long_text":
    case "attachment_ref": {
      if (typeof rawValue !== "string") {
        return { ok: false, message: `Expected string for ${field.stableFieldKey}` };
      }
      if (rules.minLength !== undefined && rawValue.length < rules.minLength) {
        return { ok: false, message: `Minimum length is ${rules.minLength}` };
      }
      if (rules.maxLength !== undefined && rawValue.length > rules.maxLength) {
        return { ok: false, message: `Maximum length is ${rules.maxLength}` };
      }
      if (rules.pattern) {
        const re = new RegExp(rules.pattern);
        if (!re.test(rawValue)) {
          return { ok: false, message: `Value does not match required pattern` };
        }
      }
      return { ok: true, value: rawValue };
    }
    case "integer": {
      if (typeof rawValue !== "number" || !Number.isInteger(rawValue)) {
        return { ok: false, message: `Expected integer for ${field.stableFieldKey}` };
      }
      if (rules.min !== undefined && rawValue < rules.min) {
        return { ok: false, message: `Minimum value is ${rules.min}` };
      }
      if (rules.max !== undefined && rawValue > rules.max) {
        return { ok: false, message: `Maximum value is ${rules.max}` };
      }
      return { ok: true, value: rawValue };
    }
    case "decimal":
    case "currency": {
      const strVal = typeof rawValue === "number" ? String(rawValue) : rawValue;
      if (typeof strVal !== "string") {
        return { ok: false, message: `Expected canonical decimal string for ${field.stableFieldKey}` };
      }
      try {
        parseDecimalScaled(strVal, 4);
      } catch {
        return { ok: false, message: `Invalid decimal format for ${field.stableFieldKey}` };
      }
      const numVal = Number(strVal);
      if (rules.min !== undefined && numVal < rules.min) {
        return { ok: false, message: `Minimum value is ${rules.min}` };
      }
      if (rules.max !== undefined && numVal > rules.max) {
        return { ok: false, message: `Maximum value is ${rules.max}` };
      }
      return { ok: true, value: strVal.trim() };
    }
    case "date": {
      if (typeof rawValue !== "string" || !ISO_DATE_RE.test(rawValue) || Number.isNaN(Date.parse(rawValue))) {
        return { ok: false, message: `Expected YYYY-MM-DD date string for ${field.stableFieldKey}` };
      }
      return { ok: true, value: rawValue };
    }
    case "datetime": {
      if (typeof rawValue !== "string" || !ISO_DATETIME_RE.test(rawValue) || Number.isNaN(Date.parse(rawValue))) {
        return { ok: false, message: `Expected ISO-8601 UTC datetime string for ${field.stableFieldKey}` };
      }
      return { ok: true, value: rawValue };
    }
    case "boolean": {
      if (typeof rawValue !== "boolean") {
        return { ok: false, message: `Expected boolean for ${field.stableFieldKey}` };
      }
      return { ok: true, value: rawValue };
    }
    case "select": {
      if (typeof rawValue !== "string") {
        return { ok: false, message: `Expected option string for ${field.stableFieldKey}` };
      }
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      if (allowed.size > 0 && !allowed.has(rawValue)) {
        return { ok: false, message: `Value "${rawValue}" is not an allowed option` };
      }
      return { ok: true, value: rawValue };
    }
    case "multi_select": {
      if (!Array.isArray(rawValue) || rawValue.some((item) => typeof item !== "string")) {
        return { ok: false, message: `Expected string array for ${field.stableFieldKey}` };
      }
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      if (allowed.size > 0 && rawValue.some((item) => !allowed.has(item))) {
        return { ok: false, message: `One or more selected options are not allowed` };
      }
      return { ok: true, value: Array.from(new Set(rawValue)) };
    }
    default:
      return { ok: false, message: `Unsupported field type` };
  }
}

/**
 * Validates incoming customFields payload against published effective field definitions
 * and enforces field-level write permissions.
 */
export function validateCustomFieldPayload(
  fields: EffectiveFieldDefinition[],
  payload: Record<string, unknown> | undefined,
  existingValues: Record<string, unknown> = {},
): CustomFieldValidationResult {
  const errors: CustomFieldValidationError[] = [];
  const normalized: Record<string, unknown> = { ...existingValues };
  const input = payload ?? {};

  const activeFields = fields.filter((f) => !f.isArchived);
  const byKey = new Map(activeFields.map((f) => [f.stableFieldKey, f]));

  // Reject unknown or archived keys in incoming write payload
  for (const key of Object.keys(input)) {
    const field = byKey.get(key);
    if (!field) {
      errors.push({ fieldKey: key, message: `Field "${key}" is not active or does not exist in schema` });
      continue;
    }
    if (!field.permissions.canEdit) {
      errors.push({ fieldKey: key, message: `Role is not permitted to edit field "${key}"` });
      continue;
    }
  }

  // Validate active fields
  for (const field of activeFields) {
    const hasIncoming = Object.prototype.hasOwnProperty.call(input, field.stableFieldKey);
    const candidate = hasIncoming
      ? input[field.stableFieldKey]
      : Object.prototype.hasOwnProperty.call(existingValues, field.stableFieldKey)
        ? existingValues[field.stableFieldKey]
        : field.defaultValue ?? null;

    if (candidate === null || candidate === undefined || candidate === "") {
      if (field.required) {
        errors.push({ fieldKey: field.stableFieldKey, message: `Field "${field.label}" is required` });
      } else if (hasIncoming) {
        delete normalized[field.stableFieldKey];
      }
      continue;
    }

    if (hasIncoming) {
      const result = validateSingleValue(field, candidate);
      if (!result.ok) {
        errors.push({ fieldKey: field.stableFieldKey, message: result.message });
      } else {
        normalized[field.stableFieldKey] = result.value;
      }
    }
  }

  return {
    valid: errors.length === 0,
    normalized,
    errors,
  };
}

/**
 * Filters stored customFields according to role read/export permissions.
 * Archived historical values remain readable if the role canView the field definition.
 */
export function filterReadableCustomFields(
  fields: EffectiveFieldDefinition[],
  stored: Record<string, unknown> | null | undefined,
  mode: "view" | "export" = "view",
): Record<string, unknown> {
  if (!stored) return {};
  const byKey = new Map(fields.map((f) => [f.stableFieldKey, f]));
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stored)) {
    const def = byKey.get(key);
    if (!def) continue;
    const allowed = mode === "export" ? def.permissions.canView && def.permissions.canExport : def.permissions.canView;
    if (allowed) {
      result[key] = value;
    }
  }
  return result;
}
