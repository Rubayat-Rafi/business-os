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
  description: string;
  quantity: string;
  unit: string;
  size: string;
  unitPrice: string;
  discount: string;
  amount: string;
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

type LineColKey = "code" | "description" | "quantity" | "unit" | "size" | "unitPrice" | "discount" | "amount";

function classifyTableHeader(header: string): LineColKey | null {
  const h = header.toLowerCase().replace(/\s+/g, " ").trim();
  if (!h) return null;
  if (/\b(upc|sku|prod\s*id|item\s*(?:no|#|num)|stock\s*(?:no|number)|code)\b/.test(h)) return "code";
  if (/\b(description|activity|item\s*descript|product\s*desc|product)\b/.test(h)) return "description";
  if (/\b(net\s*gals|gross\s*gals|qty|quantity\s*shipped|quantity|units|cases)\b/.test(h)) return "quantity";
  if (/\b(uom|unit)\b/.test(h) && !/price|cost|disc/.test(h)) return "unit";
  if (/\bsize\b/.test(h)) return "size";
  if (/\b(unit\s*price|rate|each\s*cost|price)\b/.test(h)) return "unitPrice";
  if (/\b(disc|discount)\b/.test(h)) return "discount";
  if (/\b(net\s*cost|net\s*amount|amount|total)\b/.test(h) && !/bottle|tax|gross/.test(h)) return "amount";
  return null;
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
    const rawQty = get("quantity");
    const unit = get("unit");
    const size = get("size");
    const rawPrice = get("unitPrice");
    const rawDisc = get("discount");
    const rawAmount = get("amount");

    // Skip repeated header bands or informational banners inside tables.
    if (!description && !code && !rawAmount) continue;
    if (description && !rawAmount && !rawPrice && !rawQty && !code && /^\*+/.test(description)) continue;

    const quantity = rawQty ? cleanDecimal(rawQty) : "";
    const unitPrice = rawPrice ? cleanDecimal(rawPrice) : "";
    const discount = rawDisc ? cleanDecimal(rawDisc) : "";
    const amount = rawAmount ? cleanDecimal(rawAmount) : "";
    const normGrade = normalizeFuelGrade(description);
    const fuelGrade = ["Regular", "Midgrade", "Premium", "Diesel", "E85", "Kerosene"].includes(normGrade)
      ? normGrade
      : "";

    rows.push({
      code,
      description,
      quantity,
      unit,
      size,
      unitPrice,
      discount,
      amount,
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
  const fallbackRows: OcrColumnRow[] = found.lineItems.map((item) => ({
    code: item.productCode ?? "",
    description: item.description,
    quantity: item.quantity ?? "",
    unit: item.unit ?? "",
    size: "",
    unitPrice: item.unitPrice ?? "",
    discount: "",
    amount: item.amount ?? "",
    fuelGrade: item.fuelGrade ?? "",
    page: 1,
    evidence: item.evidence,
  }));

  const lineItems = tableRows.length > 0 ? tableRows : fallbackRows;
  const documentKind = mapCategory(found.kind, reading.text);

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
