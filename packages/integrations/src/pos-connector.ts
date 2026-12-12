/**
 * Universal POS Connector Contract (Spec Section 13).
 * Read-only initially; never collects payment card numbers or PINs.
 */

export interface PosCapabilities {
  supportsProducts: boolean;
  supportsItemizedSales: boolean;
  supportsStockSnapshots: boolean;
  supportsMultipleTerminals: boolean;
  isReadOnly: boolean;
}

export interface NormalizedPosProduct {
  externalProductId: string;
  upc?: string | null;
  sku: string;
  name: string;
  unit: string;
  casePackSize?: number | null;
}

export interface NormalizedPosSaleLine {
  providerTransactionId: string;
  lineId: string;
  externalLocationId: string;
  externalProductId: string;
  eventTimeUtc: string;
  quantity: string;
  unit: string;
  transactionType: "sale" | "return" | "void";
  netAmount: string;
  currency: string;
}

export interface NormalizedPosStockSnapshot {
  externalLocationId: string;
  externalProductId: string;
  asOfUtc: string;
  quantityOnHand: string;
  unit: string;
}

export interface PosAdapterHealth {
  providerKey: string;
  status: "mock_ready" | "connected" | "disconnected" | "degraded" | "error";
  lastSyncAt: string | null;
  isMock: boolean;
  notes: string;
}

export interface PosAdapter {
  readonly providerKey: string;
  readonly isMock: boolean;
  capabilities(): PosCapabilities;
  testConnection(config: Record<string, unknown>): Promise<{ ok: boolean; message: string }>;
  fetchProducts(cursor: string | null): Promise<{ items: NormalizedPosProduct[]; nextCursor: string | null }>;
  fetchSales(cursor: string | null): Promise<{ items: NormalizedPosSaleLine[]; nextCursor: string | null }>;
  fetchStockSnapshot(cursor: string | null): Promise<{ items: NormalizedPosStockSnapshot[]; nextCursor: string | null }>;
  normalize(raw: unknown): NormalizedPosSaleLine[];
  health(): Promise<PosAdapterHealth>;
}

export class MockPosAdapter implements PosAdapter {
  readonly providerKey: string;
  readonly isMock = true;

  constructor(providerKey = "mock-pos-passport-fixture") {
    this.providerKey = providerKey;
  }

  capabilities(): PosCapabilities {
    return {
      supportsProducts: true,
      supportsItemizedSales: true,
      supportsStockSnapshots: true,
      supportsMultipleTerminals: true,
      isReadOnly: true,
    };
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    return {
      ok: true,
      message: `MOCK_ADAPTER (${this.providerKey}): Synthetic connection OK. No live POS terminal connected.`,
    };
  }

  async fetchProducts(cursor: string | null): Promise<{ items: NormalizedPosProduct[]; nextCursor: string | null }> {
    if (cursor === "done") {
      return { items: [], nextCursor: "done" };
    }
    return {
      items: [
        {
          externalProductId: "POS-SKU-1001",
          upc: "049000042566",
          sku: "SKU-COLA-20OZ",
          name: "Synthetic Cola 20oz",
          unit: "each",
          casePackSize: 24,
        },
      ],
      nextCursor: "done",
    };
  }

  async fetchSales(cursor: string | null): Promise<{ items: NormalizedPosSaleLine[]; nextCursor: string | null }> {
    if (cursor === "done") {
      return { items: [], nextCursor: "done" };
    }
    return {
      items: [
        {
          providerTransactionId: "SYNTH-TX-0001",
          lineId: "1",
          externalLocationId: "EXT-STORE-01",
          externalProductId: "POS-SKU-1001",
          eventTimeUtc: "2026-12-11T15:00:00.000Z",
          quantity: "2.0000",
          unit: "each",
          transactionType: "sale",
          netAmount: "4.9800",
          currency: "USD",
        },
      ],
      nextCursor: "done",
    };
  }

  async fetchStockSnapshot(): Promise<{ items: NormalizedPosStockSnapshot[]; nextCursor: string | null }> {
    return {
      items: [
        {
          externalLocationId: "EXT-STORE-01",
          externalProductId: "POS-SKU-1001",
          asOfUtc: "2026-12-11T15:00:00.000Z",
          quantityOnHand: "120.0000",
          unit: "each",
        },
      ],
      nextCursor: "done",
    };
  }

  normalize(raw: unknown): NormalizedPosSaleLine[] {
    if (!Array.isArray(raw)) return [];
    return raw as NormalizedPosSaleLine[];
  }

  async health(): Promise<PosAdapterHealth> {
    return {
      providerKey: this.providerKey,
      status: "mock_ready",
      lastSyncAt: null,
      isMock: true,
      notes: "Synthetic fixture adapter only; live Gilbarco Passport / Verifone access not configured.",
    };
  }
}
