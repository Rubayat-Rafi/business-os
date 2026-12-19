/**
 * Structured table and column extraction on top of Docling Markdown & RapidOCR rows.
 * Preserves multi-column scan tables intact and maps recognized headers into uniform
 * editable line-item columns for the BusinessOS OCR Scanner & Records tab.
 */
import { normalizeFuelGrade } from "@businessos/business-rules";
import { findFields, parseNumber, type FoundField, type SuggestedDocumentKind } from "./find-fields.js";
import type { DocumentReading } from "./read-document.js";

export interface OcrDetectedTable {
  page: number;
  title: string;
  headers: string[];
  rows: string[][];
}

export interface OcrColumnRow {
  code: string;
  upc?: string;
  description: string;
  quantity: string;
  unit: string;
  size: string;
  casePackSize?: string;
  unitPrice: string;
  discount: string;
  amount: string;
  bottleCost?: string;
  fuelGrade: string;
  page: number;
  evidence: string;
}

export interface OcrStructuredExtraction {
  documentKind:
    | "fuel_delivery"
    | "fuel_invoice"
    | "inventory_receipt"
    | "utility_bill"
    | "license"
    | "insurance_permit"
    | "general_document";
  vendor: string;
  referenceNumber: string;
  documentDate: string;
  dueDate: string;
  subtotal: string;
  tax: string;
  total: string;
  fields: FoundField[];
  lineItems: OcrColumnRow[];
  detectedTables: OcrDetectedTable[];
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const clean = inner.endsWith("|") ? inner.slice(0, -1) : inner;
  return clean.split("|").map((c) => c.trim());
}

function isMarkdownDivider(line: string): boolean {
  return /^\s*\|?[\s:-]+(?:\|[\s:-]+)+\|?\s*$/.test(line);
}

/** Extract all Markdown tables from page-level OCR text. */
export function parseMarkdownTables(pageReadings: Array<{ page: number; text: string }>): OcrDetectedTable[] {
  const tables: OcrDetectedTable[] = [];

  for (const page of pageReadings) {
    const lines = page.text.split(/\r?\n/);
    let idx = 0;
    let lastHeading = "";

    while (idx < lines.length) {
      const line = lines[idx]!.trim();
      if (line.startsWith("#")) {
        lastHeading = line.replace(/^#{1,6}\s+/, "").trim();
        idx += 1;
        continue;
      }

      if (
        line.startsWith("|") &&
        idx + 1 < lines.length &&
        isMarkdownDivider(lines[idx + 1]!)
      ) {
        const headers = splitMarkdownRow(line);
        idx += 2;
        const rows: string[][] = [];
        while (idx < lines.length && lines[idx]!.trim().startsWith("|")) {
          const cells = splitMarkdownRow(lines[idx]!);
          const padded = headers.map((_, colIdx) => cells[colIdx] ?? "");
          if (padded.some((c) => c.length > 0)) {
            rows.push(padded);
          }
          idx += 1;
        }
        if (headers.length >= 2 && rows.length > 0) {
          tables.push({
            page: page.page,
            title: lastHeading || `Table on page ${page.page}`,
            headers,
            rows,
          });
        }
        continue;
      }

      // Also capture RapidOCR pipe-separated multi-column groups when >= 2 consecutive rows share pipes.
      if (!line.startsWith("|") && line.includes("  |  ")) {
        const block: string[][] = [];
        let j = idx;
        while (j < lines.length && lines[j]!.includes("  |  ")) {
          block.push(lines[j]!.split(/\s+\|\s+/).map((c) => c.trim()));
          j += 1;
        }
        if (block.length >= 2) {
          const maxCols = Math.max(...block.map((r) => r.length));
          if (maxCols >= 2 && maxCols <= 10) {
            const headers = Array.from({ length: maxCols }, (_, c) => `Col ${c + 1}`);
            const rows = block.map((r) => headers.map((_, c) => r[c] ?? ""));
            tables.push({
              page: page.page,
              title: lastHeading || `Scan columns (page ${page.page})`,
              headers,
              rows,
            });
          }
        }
        idx = j;
        continue;
      }

      idx += 1;
    }
  }

  return tables;
}

type LineColKey =
  | "code"
  | "upc"
  | "description"
  | "quantity"
  | "unit"
  | "size"
  | "casePackSize"
  | "unitPrice"
  | "discount"
  | "amount"
  | "bottleCost";

function classifyTableHeader(header: string): LineColKey | null {
  const h = header.toLowerCase().replace(/\s+/g, " ").trim();
  if (!h) return null;
  if (/\b(upc|barcode|ean|gtin)\b/.test(h)) return "upc";
  if (/\b(sku|prod\s*id|item\s*(?:no|#|num)|stock\s*(?:no|number)|code)\b/.test(h)) return "code";
  if (/\b(description|activity|item\s*descript|product\s*desc|product)\b/.test(h)) return "description";
  if (/\b(net\s*bottle\s*cost|bottle\s*cost|btl\s*cost)\b/.test(h)) return "bottleCost";
  if (/\b(net\s*gals|gross\s*gals|qty|quantity\s*shipped|quantity|cases)\b/.test(h)) return "quantity";
  if (/\b(units|pack|btl\s*\/\s*cs|per\s*case)\b/.test(h)) return "casePackSize";
  if (/\b(uom|unit)\b/.test(h) && !/price|cost|disc|units/.test(h)) return "unit";
  if (/\bsize\b/.test(h)) return "size";
  if (/\b(unit\s*price|rate|each\s*cost|price)\b/.test(h)) return "unitPrice";
  if (/\b(disc|discount)\b/.test(h)) return "discount";
  if (/\b(net\s*cost|net\s*amount|amount|total)\b/.test(h) && !/bottle|tax|gross/.test(h)) return "amount";
  return null;
}

function normalizeExtractedUpc(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length === 11) return `0${digits}`;
  if (digits.length >= 8 && digits.length <= 14) return digits;
  return "";
}

function normalizeSizeToken(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\b1SO\s*ML\b/g, "750ML")
    .replace(/\bSO\s*ML\b/g, "50ML")
    .replace(/\b([0-9]+)O\s*ML\b/g, "$10ML")
    .replace(/\s+/g, "");
}

function parseMoneyTokens(raw: string): number[] {
  const cleaned = raw
    .replace(/\b([0-9]+),([0-9]{2})\b/g, "$1.$2")
    .replace(/([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*\.\s*([0-9]{2})\b/g, "$1.$2");
  const matches = cleaned.matchAll(/(?:\$|(?<=\s|^)S)\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2}|[0-9]{3,5})\b/g);
  const values: number[] = [];
  for (const m of matches) {
    const token = m[1]!.replace(/,/g, "");
    const val = Number(token);
    if (!Number.isFinite(val)) continue;
    // Handle missing decimal point on OCR'd monetary tokens like "23520" -> 235.20 only when preceded by S/$
    if (!token.includes(".") && val >= 100) {
      values.push(Number((val / 100).toFixed(2)));
    } else if (token.includes(".")) {
      values.push(val);
    }
  }
  return values;
}

function deriveCaseQuantity(args: {
  casePackSize: number;
  unitPrice: number | null;
  discountBasis: number | null;
  netCost: number | null;
  bottleCost: number | null;
  explicitPrefix: string;
}): string {
  const { casePackSize, unitPrice, discountBasis, netCost, bottleCost, explicitPrefix } = args;
  if (bottleCost !== null && netCost !== null && bottleCost > 0 && casePackSize > 0) {
    const derived = netCost / (casePackSize * bottleCost);
    if (derived >= 0.9 && Math.abs(derived - Math.round(derived)) <= 0.08) {
      return String(Math.round(derived));
    }
  }
  if (unitPrice !== null && netCost !== null) {
    const effective = unitPrice - (discountBasis ?? 0);
    if (effective > 0) {
      const derived = netCost / effective;
      if (derived >= 0.9 && Math.abs(derived - Math.round(derived)) <= 0.08) {
        return String(Math.round(derived));
      }
    }
  }
  const slash = explicitPrefix.match(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/);
  if (slash) {
    const n = Number(slash[2] || slash[1]);
    if (n >= 1 && n <= 200) return String(n);
  }
  return "1";
}

/**
 * Parse wholesale beverage/convenience distributor invoice lines that carry
 * Item/SKU + UOM + Size + Pack + Description + 11–13 digit UPC + price columns
 * (e.g. Southern Glazer's, RNDC, and similar PDFs). Stops at out-of-stock blocks.
 */
export function parseDistributorBarcodeLines(pageReadings: Array<{ page: number; text: string }>): OcrColumnRow[] {
  const rows: OcrColumnRow[] = [];
  const linePattern =
    /(?:\b([0-9]{3,7})\b\s+)?([^\n]{0,30}?)\b(CS|BTL|EA)\b(?:\s+[|Il!j]\s+|\s+)([0-9]{1,4}(?:\.[0-9]+)?\s*(?:ML|L|FOZ|OZ|CL|GAL|PK|CT)|1[sS][oO]\s*ML|[sS][oO]\s*ML)(?:\s+[|Il!j]\s+|\s+)([0-9]{1,3})\s+(.+?)\s+\b([0-9]{11,13})\b(.*)$/i;

  for (const page of pageReadings) {
    const rawLines = page.text.split(/\r?\n/);
    let prevSku = "";

    for (let i = 0; i < rawLines.length; i += 1) {
      const current = rawLines[i]!.replace(/\s+/g, " ").trim();
      if (!current) continue;
      if (/TEMPORARIL\s*Y\s+OUT\s+OF\s+STOCK/i.test(current)) {
        break;
      }

      let candidate = current;
      // Join continuation line when item/CS/size is split from the UPC/price tail.
      if (!/\b[0-9]{11,13}\b/.test(candidate) && /\b(CS|BTL|EA)\b/i.test(candidate) && i + 1 < rawLines.length) {
        const nextLine = rawLines[i + 1]!.replace(/\s+/g, " ").trim();
        if (nextLine && /\b[0-9]{11,13}\b/.test(nextLine)) {
          candidate = `${candidate} ${nextLine}`;
          i += 1;
        }
      }

      const match = candidate.match(linePattern);
      if (!match) {
        const loneSku = current.match(/^\|?\s*([0-9]{4,7})\s*$/);
        if (loneSku) prevSku = loneSku[1]!;
        continue;
      }

      const sku = (match[1] || prevSku || "").trim();
      prevSku = "";
      const prefix = (match[2] || "").trim();
      const unit = (match[3] || "CS").toUpperCase();
      const size = normalizeSizeToken(match[4] || "");
      const packNum = Number(match[5]);
      const description = (match[6] || "")
        .replace(/^[|:\s-]+|[|:\s-]+$/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      const rawUpc = match[7] || "";
      const upc = normalizeExtractedUpc(rawUpc);
      const tail = (match[8] || "").trim();

      if (!upc || !description || !Number.isFinite(packNum) || packNum < 1 || packNum > 240) continue;

      const prices = parseMoneyTokens(tail);
      let unitPrice: number | null = null;
      let discountBasis: number | null = null;
      let discountAmt: number | null = null;
      let netCost: number | null = null;
      let bottleCost: number | null = null;

      if (prices.length >= 5) {
        unitPrice = prices[0]!;
        discountBasis = prices[1]!;
        discountAmt = prices[2]!;
        netCost = prices[3]!;
        bottleCost = prices[4]!;
      } else if (prices.length === 4) {
        unitPrice = prices[0]!;
        discountBasis = prices[1]!;
        discountAmt = prices[1]!;
        netCost = prices[2]!;
        bottleCost = prices[3]!;
      } else if (prices.length === 3) {
        unitPrice = prices[0]!;
        netCost = prices[1]!;
        bottleCost = prices[2]!;
      } else if (prices.length === 2) {
        unitPrice = prices[0]!;
        netCost = prices[1]!;
      } else if (prices.length === 1) {
        netCost = prices[0]!;
      }

      const quantity = deriveCaseQuantity({
        casePackSize: packNum,
        unitPrice,
        discountBasis,
        netCost,
        bottleCost,
        explicitPrefix: prefix,
      });

      const fmt = (v: number | null) => (v === null ? "" : v.toFixed(2));
      rows.push({
        code: sku || upc,
        upc,
        description,
        quantity,
        unit: unit === "CS" ? "CS" : unit,
        size,
        casePackSize: String(packNum),
        unitPrice: fmt(unitPrice),
        discount: fmt(discountAmt),
        amount: fmt(netCost),
        bottleCost: fmt(bottleCost),
        fuelGrade: "",
        page: page.page,
        evidence: `Page ${page.page} · ${candidate.slice(0, 260)}`,
      });
    }
  }

  return rows;
}

function cleanDecimal(raw: string): string {
  const num = parseNumber(raw);
  return num ?? raw.trim();
}

function tableToColumnRows(table: OcrDetectedTable): OcrColumnRow[] {
  const colMap = new Map<LineColKey, number>();
  table.headers.forEach((hdr, i) => {
    const key = classifyTableHeader(hdr);
    if (key && !colMap.has(key)) colMap.set(key, i);
  });

  if (!colMap.has("description") && !colMap.has("amount") && !colMap.has("quantity")) {
    return [];
  }

  const rows: OcrColumnRow[] = [];
  for (const cells of table.rows) {
    const joined = cells.join(" ").trim();
    if (!joined) continue;
    if (/^\s*(total|subtotal|grand total|sales summary|gallonage)\b/i.test(joined)) continue;
    if (cells.every((c, idx) => !c || c.toLowerCase() === table.headers[idx]?.toLowerCase())) continue;

    const get = (k: LineColKey) => {
      const idx = colMap.get(k);
      return idx !== undefined ? (cells[idx] ?? "").trim() : "";
    };

    const description = get("description");
    const code = get("code");
    const rawUpc = get("upc");
    const upc = rawUpc ? normalizeExtractedUpc(rawUpc) : "";
    const rawQty = get("quantity");
    const unit = get("unit");
    const size = get("size");
    const casePackSize = get("casePackSize").replace(/[^0-9]/g, "");
    const rawPrice = get("unitPrice");
    const rawDisc = get("discount");
    const rawAmount = get("amount");
    const rawBottleCost = get("bottleCost");

    // Skip repeated header bands or informational banners inside tables.
    if (!description && !code && !upc && !rawAmount) continue;
    if (description && !rawAmount && !rawPrice && !rawQty && !code && !upc && /^\*+/.test(description)) continue;

    const quantity = rawQty ? cleanDecimal(rawQty) : "";
    const unitPrice = rawPrice ? cleanDecimal(rawPrice) : "";
    const discount = rawDisc ? cleanDecimal(rawDisc) : "";
    const amount = rawAmount ? cleanDecimal(rawAmount) : "";
    const bottleCost = rawBottleCost ? cleanDecimal(rawBottleCost) : "";
    const normGrade = normalizeFuelGrade(description);
    const fuelGrade = ["Regular", "Midgrade", "Premium", "Diesel", "E85", "Kerosene"].includes(normGrade)
      ? normGrade
      : "";

    rows.push({
      code: code || upc,
      upc,
      description,
      quantity,
      unit,
      size,
      casePackSize,
      unitPrice,
      discount,
      amount,
      bottleCost,
      fuelGrade,
      page: table.page,
      evidence: `Page ${table.page} · ${cells.filter(Boolean).join(" | ")}`,
    });
  }
  return rows;
}

function mapCategory(kind: SuggestedDocumentKind, text: string): OcrStructuredExtraction["documentKind"] {
  if (kind === "fuel_delivery" || kind === "fuel_invoice" || kind === "inventory_receipt") return kind;
  if (kind === "license") return /\b(insurance|policy|insured)\b/i.test(text) ? "insurance_permit" : "license";
  if (kind === "bill") {
    if (/\b(insurance|policy|premium)\b/i.test(text)) return "insurance_permit";
    if (/\b(electric\w*|power|water|sewer|utility|utilities|kwh|internet|phone|waste|trash|natural gas|service period)\b/i.test(text)) {
      return "utility_bill";
    }
    if (/\b(cases?|cs|sku|upc|pk|pack|units?|restock|wholesale|beverages?|tobacco)\b/i.test(text)) {
      return "inventory_receipt";
    }
    return "general_document";
  }
  return "general_document";
}

function fieldValue(fields: FoundField[], ...keys: string[]): string {
  for (const key of keys) {
    const f = fields.find((x) => x.key === key && x.value);
    if (f) return f.value;
  }
  return "";
}

/** Build structured summary columns, editable line items, and raw detected scan tables from a DocumentReading. */
export function extractOcrStructuredData(reading: DocumentReading): OcrStructuredExtraction {
  const pageReadings =
    reading.pageReadings && reading.pageReadings.length > 0
      ? reading.pageReadings
      : reading.text.split("\f").map((text, idx) => ({ page: idx + 1, text }));

  const detectedTables = parseMarkdownTables(pageReadings);
  const found = findFields(reading.text);

  const tableRows = detectedTables.flatMap((t) => tableToColumnRows(t));
  const distributorRows = parseDistributorBarcodeLines(pageReadings);
  const fallbackRows: OcrColumnRow[] = found.lineItems.map((item) => ({
    code: item.productCode ?? "",
    upc: "",
    description: item.description,
    quantity: item.quantity ?? "",
    unit: item.unit ?? "",
    size: "",
    casePackSize: "",
    unitPrice: item.unitPrice ?? "",
    discount: "",
    amount: item.amount ?? "",
    bottleCost: "",
    fuelGrade: item.fuelGrade ?? "",
    page: 1,
    evidence: item.evidence,
  }));

  const useDistributor =
    distributorRows.length > 0 && (tableRows.length === 0 || tableRows.every((r) => !r.upc));
  const lineItems = useDistributor ? distributorRows : tableRows.length > 0 ? tableRows : fallbackRows;
  let documentKind = mapCategory(found.kind, reading.text);
  if (useDistributor && (documentKind === "general_document" || documentKind === "license")) {
    documentKind = "inventory_receipt";
  }

  return {
    documentKind,
    vendor: fieldValue(found.fields, "vendor"),
    referenceNumber: fieldValue(found.fields, "invoiceNumber", "bolReference", "licenseNumber", "accountNumber", "poNumber"),
    documentDate: fieldValue(found.fields, "invoiceDate", "deliveryDate", "loadDate", "documentDate", "issueDate"),
    dueDate: fieldValue(found.fields, "dueDate", "expiryDate"),
    subtotal: fieldValue(found.fields, "subtotal"),
    tax: fieldValue(found.fields, "tax"),
    total: fieldValue(found.fields, "total"),
    fields: found.fields,
    lineItems,
    detectedTables,
  };
}
