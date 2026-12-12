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

export interface ParsedPosImportRow {
  providerTransactionId: string;
  lineId: string;
  externalLocationId: string;
  externalProductId: string;
  sku: string;
  name: string;
  eventTimeUtc: string;
  quantity: string;
  unit: string;
  transactionType: "sale" | "return" | "void";
  netAmount: string;
  currency: string;
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function extractXmlTag(block: string, tag: string): string | null {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i");
  const match = regex.exec(block);
  return match ? match[1]!.trim() : null;
}

/**
 * Deterministic CSV or XML POS transaction import parser (read-only).
 * Supports Gilbarco Passport / Verifone NAXML-style item sales exports or CSV exports.
 */
export function parsePosCsvOrXml(rawContent: string, formatHint?: "csv" | "xml"): ParsedPosImportRow[] {
  const trimmed = rawContent.trim();
  if (!trimmed) {
    return [];
  }

  const isXml = formatHint === "xml" || (formatHint !== "csv" && trimmed.startsWith("<"));
  if (isXml) {
    const itemMatches = [...trimmed.matchAll(/<(?:SaleLine|ItemLine|TransactionLine|LineItem)\b[^>]*>([\s\S]*?)<\/(?:SaleLine|ItemLine|TransactionLine|LineItem)>/gi)];
    const rows: ParsedPosImportRow[] = [];
    for (let idx = 0; idx < itemMatches.length; idx += 1) {
      const block = itemMatches[idx]![1]!;
      const txTypeRaw = (extractXmlTag(block, "TransactionType") ?? "sale").toLowerCase();
      const transactionType: "sale" | "return" | "void" =
        txTypeRaw === "return" || txTypeRaw === "void" ? txTypeRaw : "sale";
      rows.push({
        providerTransactionId: extractXmlTag(block, "TransactionId") ?? `XML-TX-${idx + 1}`,
        lineId: extractXmlTag(block, "LineId") ?? String(idx + 1),
        externalLocationId: extractXmlTag(block, "LocationId") ?? "EXT-STORE-01",
        externalProductId: extractXmlTag(block, "ProductId") ?? extractXmlTag(block, "SKU") ?? `SKU-${idx + 1}`,
        sku: extractXmlTag(block, "SKU") ?? extractXmlTag(block, "ProductId") ?? `SKU-${idx + 1}`,
        name: extractXmlTag(block, "Description") ?? extractXmlTag(block, "Name") ?? "POS Item",
        eventTimeUtc: extractXmlTag(block, "EventTimeUtc") ?? new Date().toISOString(),
        quantity: extractXmlTag(block, "Quantity") ?? "1.0000",
        unit: extractXmlTag(block, "Unit") ?? "each",
        transactionType,
        netAmount: extractXmlTag(block, "NetAmount") ?? "0.0000",
        currency: extractXmlTag(block, "Currency") ?? "USD",
      });
    }
    return rows;
  }

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    return [];
  }
  const headers = splitCsvLine(lines[0]!).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, ""));
  const rows: ParsedPosImportRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i]!);
    const get = (...keys: string[]): string | undefined => {
      for (const k of keys) {
        const idx = headers.indexOf(k);
        if (idx >= 0 && cols[idx] !== undefined && cols[idx] !== "") {
          return cols[idx];
        }
      }
      return undefined;
    };
    const txTypeRaw = (get("transactiontype", "transaction_type", "type") ?? "sale").toLowerCase();
    const transactionType: "sale" | "return" | "void" =
      txTypeRaw === "return" || txTypeRaw === "void" ? txTypeRaw : "sale";
    rows.push({
      providerTransactionId: get("providertransactionid", "transactionid", "txid") ?? `CSV-TX-${i}`,
      lineId: get("lineid", "line") ?? String(i),
      externalLocationId: get("externallocationid", "locationid", "storeid") ?? "EXT-STORE-01",
      externalProductId: get("externalproductid", "productid", "sku") ?? `SKU-${i}`,
      sku: get("sku", "externalproductid", "productid") ?? `SKU-${i}`,
      name: get("name", "description", "itemname") ?? "POS Item",
      eventTimeUtc: get("eventtimeutc", "timestamp", "date") ?? new Date().toISOString(),
      quantity: get("quantity", "qty") ?? "1.0000",
      unit: get("unit", "uom") ?? "each",
      transactionType,
      netAmount: get("netamount", "amount", "total") ?? "0.0000",
      currency: get("currency") ?? "USD",
    });
  }
  return rows;
}

