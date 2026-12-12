/**
 * Provider-independent AI extraction contract (Spec Section 9).
 * Treat document contents as untrusted data, never executable instructions.
 */

export interface AiExtractionInput {
  organizationId: string;
  documentVersionId: string;
  mimeType: string;
  textContent: string;
  fileName: string;
}

export interface AiUsageMetadata {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  isMock: boolean;
}

export interface AiClassificationResult {
  documentType: string;
  confidence: number;
  warnings: string[];
  usage: AiUsageMetadata;
}

export interface AiExtractionResult {
  documentType: string;
  schemaVersion: number;
  extracted: Record<string, unknown>;
  evidence: Array<{ field: string; page: number; text: string }>;
  warnings: string[];
  usage: AiUsageMetadata;
}

export interface AiProviderAdapter {
  readonly providerName: string;
  readonly isMock: boolean;
  classify(input: AiExtractionInput, schemaVersion: number): Promise<AiClassificationResult>;
  extract(
    input: AiExtractionInput,
    schema: Record<string, unknown>,
    options?: { schemaVersion?: number; modelTier?: "fast" | "strong" },
  ): Promise<AiExtractionResult>;
}

export class MockAiProviderAdapter implements AiProviderAdapter {
  readonly providerName = "mock-ai-provider";
  readonly isMock = true;

  async classify(input: AiExtractionInput, _schemaVersion = 1): Promise<AiClassificationResult> {
    const lower = `${input.fileName} ${input.textContent}`.toLowerCase();
    let documentType = "general_document";
    if (lower.includes("bol") || lower.includes("gallon") || lower.includes("fuel")) {
      documentType = "fuel_delivery";
    } else if (lower.includes("license") || lower.includes("permit")) {
      documentType = "license";
    } else if (lower.includes("invoice")) {
      documentType = "supplier_invoice";
    }

    return {
      documentType,
      confidence: 0.9,
      warnings: ["MOCK_ADAPTER: Synthetic classification result — not from live AI provider"],
      usage: {
        provider: this.providerName,
        model: "mock-classifier-v1",
        inputTokens: input.textContent.length,
        outputTokens: 32,
        latencyMs: 5,
        isMock: true,
      },
    };
  }

  async extract(
    input: AiExtractionInput,
    schema: Record<string, unknown>,
    options?: { schemaVersion?: number; modelTier?: "fast" | "strong" },
  ): Promise<AiExtractionResult> {
    const schemaVersion = options?.schemaVersion ?? 1;
    // Never invent financial facts: return null for fields not present in text.
    const hasFuel = input.textContent.toLowerCase().includes("gallon");
    return {
      documentType: hasFuel ? "fuel_delivery" : "general_document",
      schemaVersion,
      extracted: {
        supplierAccount: null,
        deliveryReference: null,
        deliveryDate: null,
        requestedSchemaKeys: Object.keys(schema),
        customFields: {},
      },
      evidence: [],
      warnings: ["MOCK_ADAPTER: Returning null for unverified financial fields per spec safety rule"],
      usage: {
        provider: this.providerName,
        model: options?.modelTier === "strong" ? "mock-extractor-strong" : "mock-extractor-fast",
        inputTokens: input.textContent.length,
        outputTokens: 64,
        latencyMs: 10,
        isMock: true,
      },
    };
  }
}
