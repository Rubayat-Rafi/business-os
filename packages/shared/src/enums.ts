export const ORG_ROLES = [
  "org_owner",
  "regional_manager",
  "store_manager",
  "reviewer_accountant",
  "employee",
  "connector_service",
] as const;

export type OrgRole = (typeof ORG_ROLES)[number];

export const CUSTOM_FIELD_TYPES = [
  "text",
  "long_text",
  "integer",
  "decimal",
  "currency",
  "date",
  "datetime",
  "boolean",
  "select",
  "multi_select",
  "attachment_ref",
] as const;

export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CONFIG_SCOPE_TYPES = [
  "platform",
  "organization",
  "location",
  "role",
  "user",
] as const;

export type ConfigScopeType = (typeof CONFIG_SCOPE_TYPES)[number];

export const CONFIG_STATUSES = ["draft", "published", "archived"] as const;
export type ConfigStatus = (typeof CONFIG_STATUSES)[number];

export const INVENTORY_AUTHORITY_MODES = [
  "businessos_ledger",
  "external_authority",
] as const;
export type InventoryAuthorityMode = (typeof INVENTORY_AUTHORITY_MODES)[number];

export const DOCUMENT_STATUSES = [
  "draft",
  "verified",
  "upcoming",
  "due",
  "overdue",
  "paid",
  "renewed",
  "waived",
  "canceled",
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const INGESTION_SOURCE_CHANNELS = [
  "manual_upload",
  "email_forwarding",
  "gmail_api",
  "api_connector",
] as const;
export type IngestionSourceChannel = (typeof INGESTION_SOURCE_CHANNELS)[number];

export const PROCESSING_JOB_STATES = [
  "received",
  "quarantined",
  "queued",
  "extracting",
  "validating",
  "needs_review",
  "validated",
  "posted",
  "reconciled",
  "failed",
  "dead_letter",
] as const;
export type ProcessingJobState = (typeof PROCESSING_JOB_STATES)[number];

export const INTEGRATION_CATEGORIES = [
  "email",
  "pos",
  "ai",
  "external_inventory",
] as const;
export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];
