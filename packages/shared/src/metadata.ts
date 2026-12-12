import { z } from "zod";
import { CONFIG_SCOPE_TYPES, CUSTOM_FIELD_TYPES, ORG_ROLES } from "./enums.js";

export const stableFieldKeyRegex = /^fld_[a-z][a-z0-9_]{1,48}$/;

export const fieldValidationSchema = z
  .object({
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).max(10000).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    pattern: z.string().max(200).optional(),
    currencyCode: z.string().length(3).optional(),
  })
  .strict()
  .default({});

export const fieldPermissionInputSchema = z.object({
  role: z.enum(ORG_ROLES),
  canView: z.boolean().default(true),
  canEdit: z.boolean().default(true),
  canExport: z.boolean().default(true),
  canAiAccess: z.boolean().default(false),
});

export const createFieldDefinitionSchema = z.object({
  stableFieldKey: z
    .string()
    .regex(stableFieldKeyRegex, "stableFieldKey must match ^fld_[a-z][a-z0-9_]{1,48}$"),
  moduleKey: z.string().min(2).max(64),
  scopeType: z.enum(CONFIG_SCOPE_TYPES).default("organization"),
  organizationId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  targetRole: z.enum(ORG_ROLES).nullable().optional(),
  label: z.string().min(1).max(120),
  fieldType: z.enum(CUSTOM_FIELD_TYPES),
  required: z.boolean().default(false),
  defaultValue: z.unknown().nullable().optional(),
  validationRules: fieldValidationSchema.optional(),
  options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).nullable().optional(),
  displayOrder: z.number().int().min(0).default(0),
  permissions: z.array(fieldPermissionInputSchema).optional(),
});

export const updateFieldDefinitionSchema = z.object({
  label: z.string().min(1).max(120).optional(),
  required: z.boolean().optional(),
  defaultValue: z.unknown().nullable().optional(),
  validationRules: fieldValidationSchema.optional(),
  options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).nullable().optional(),
  displayOrder: z.number().int().min(0).optional(),
  isArchived: z.boolean().optional(),
  permissions: z.array(fieldPermissionInputSchema).optional(),
});

export type CreateFieldDefinitionInput = z.infer<typeof createFieldDefinitionSchema>;
export type UpdateFieldDefinitionInput = z.infer<typeof updateFieldDefinitionSchema>;

export interface EffectiveFieldDefinition {
  id: string;
  stableFieldKey: string;
  moduleKey: string;
  scopeType: (typeof CONFIG_SCOPE_TYPES)[number];
  organizationId: string | null;
  locationId: string | null;
  targetRole: (typeof ORG_ROLES)[number] | null;
  label: string;
  fieldType: (typeof CUSTOM_FIELD_TYPES)[number];
  required: boolean;
  defaultValue: unknown;
  validationRules: Record<string, unknown>;
  options: Array<{ value: string; label: string }> | null;
  displayOrder: number;
  isArchived: boolean;
  version: number;
  permissions: {
    canView: boolean;
    canEdit: boolean;
    canExport: boolean;
    canAiAccess: boolean;
  };
}
