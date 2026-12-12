/**
 * Extension & Future Marketplace Boundaries (v1.1 Section 7.1 / 7.2).
 *
 * Step 1 establishes clean interface contracts without prematurely building
 * the full no-code builder or third-party developer marketplace.
 * Third-party extensions must execute outside the core API process and only
 * access tenant data via scoped APIs + founder approval + customer consent.
 */

export const EXTENSION_CAPABILITIES = [
  "document_classifier",
  "document_extractor",
  "pos_connector",
  "dashboard_widget",
  "workflow_action",
] as const;

export type ExtensionCapability = (typeof EXTENSION_CAPABILITIES)[number];

export interface ExtensionManifest {
  extensionId: string;
  version: string;
  minPlatformVersion: string;
  publisherName: string;
  displayName: string;
  capabilities: ExtensionCapability[];
  requiredDataScopes: string[];
  webhookEndpoint?: string;
  isolationMode: "external_http" | "sandboxed_worker";
}

export interface ConfigurationRequestContract {
  organizationId: string;
  moduleKey: string;
  requestType: "new_field" | "rename_field" | "layout_change" | "workflow_rule" | "extraction_schema";
  title: string;
  details: Record<string, unknown>;
}
