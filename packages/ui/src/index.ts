import type { CustomFieldType, EffectiveFieldDefinition } from "@businessos/shared";

export interface FieldInputDescriptor {
  key: string;
  label: string;
  inputType: "text" | "textarea" | "number" | "date" | "datetime-local" | "checkbox" | "select" | "multi_select";
  required: boolean;
  readOnly: boolean;
  options?: Array<{ value: string; label: string }>;
}

const TYPE_TO_INPUT: Record<CustomFieldType, FieldInputDescriptor["inputType"]> = {
  text: "text",
  long_text: "textarea",
  integer: "number",
  decimal: "text",
  currency: "text",
  date: "date",
  datetime: "datetime-local",
  boolean: "checkbox",
  select: "select",
  multi_select: "multi_select",
  attachment_ref: "text",
};

export function toFieldInputDescriptors(fields: EffectiveFieldDefinition[]): FieldInputDescriptor[] {
  return fields
    .filter((f) => !f.isArchived && f.permissions.canView)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((f) => ({
      key: f.stableFieldKey,
      label: f.label,
      inputType: TYPE_TO_INPUT[f.fieldType],
      required: f.required,
      readOnly: !f.permissions.canEdit,
      options: f.options ?? undefined,
    }));
}
