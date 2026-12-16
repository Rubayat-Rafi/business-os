/**
 * Finds labeled values and line items in document text, with no AI.
 * Every "Label: value" pair becomes a field under the document's own label, so a new
 * kind of document shows its own columns. Known labels ("Invoice #", "BOL", "Due date")
 * also get a fixed key, which the fuel, bills and inventory forms read.
 * Nothing is guessed: a value appears only if the text contains it.
 */
import { normalizeFuelGrade } from "@businessos/business-rules";

export type FieldValueType = "text" | "number" | "money" | "date" | "gallons";

export interface FoundField {
  key: string;
  label: string;
  value: string;
  type: FieldValueType;
  evidence: string;
}

export interface FoundLineItem {
  description: string;
  quantity: string | null;
  unit: string | null;
  unitPrice: string | null;
  amount: string | null;
  fuelGrade: string | null;
  productCode: string | null;
  evidence: string;
}

export type SuggestedDocumentKind = "fuel_delivery" | "fuel_invoice" | "bill" | "license" | "inventory_receipt" | "other";

export interface FoundFields {
  kind: SuggestedDocumentKind;
  fields: FoundField[];
  lineItems: FoundLineItem[];
}

interface KnownLabel {
  key: string;
  label: string;
  type: FieldValueType;
  pattern: RegExp;
}

/** Order matters: the first pattern that matches a label wins. Patterns run on the lowercased label. */
const KNOWN_LABELS: KnownLabel[] = [
  { key: "invoiceDate", label: "Invoice date", type: "date", pattern: /^(invoice|billing|bill|statement)\s*date$|^date of invoice$/ },
  { key: "deliveryDate", label: "Delivery date", type: "date", pattern: /^(delivery|delivered|deliver|drop|ship|shipped|shipping)\s*(date)?$|^date\s*(delivered|of delivery)$/ },
  { key: "loadDate", label: "Load date", type: "date", pattern: /^(load|loading|lift|lifting)\s*date$/ },
  { key: "dueDate", label: "Due date", type: "date", pattern: /^(payment\s*)?due(\s*date|\s*by|\s*on)?$|^pay\s*by$|^payment\s*due\s*date$/ },
  { key: "expiryDate", label: "Expires", type: "date", pattern: /^(expir(es|ation|y)(\s*date)?|exp\.?\s*date|valid\s*(until|thru|through|to)|renewal\s*date)$/ },
  { key: "issueDate", label: "Issued", type: "date", pattern: /^(issue[d]?(\s*date)?|effective(\s*date)?|date\s*issued)$/ },
  { key: "documentDate", label: "Date", type: "date", pattern: /^date$/ },
  { key: "invoiceNumber", label: "Invoice #", type: "text", pattern: /^(invoice|inv)\.?\s*(no|number|num|#|id|ref|reference)?\.?$/ },
  { key: "bolReference", label: "Ticket / BOL #", type: "text", pattern: /^(bol|b\/l|bill\s*of\s*lading|(delivery\s*)?ticket|manifest|load)\s*(no|number|num|#|ref|reference)?\.?$/ },
  { key: "accountNumber", label: "Account #", type: "text", pattern: /^(account|acct|customer|cust)\.?\s*(no|number|num|#|id)?\.?$/ },
  { key: "poNumber", label: "PO #", type: "text", pattern: /^(po|p\.o\.|purchase\s*order)\s*(no|number|num|#)?\.?$/ },
  { key: "licenseNumber", label: "License #", type: "text", pattern: /^(license|licence|permit|certificate|registration)\s*(no|number|num|#|id)?\.?$/ },
  { key: "total", label: "Total", type: "money", pattern: /^(grand\s*)?total(\s*(due|amount|invoice|payable))?$|^(amount|balance|total\s*amount)\s*due$|^invoice\s*total$|^amount$|^total\s*charges$|^new\s*balance$/ },
  { key: "subtotal", label: "Subtotal", type: "money", pattern: /^sub\s*-?\s*total$/ },
  { key: "tax", label: "Tax", type: "money", pattern: /^(sales\s*)?tax(es)?$|^(state|federal|excise|fuel)\s*tax(es)?$/ },
  { key: "freight", label: "Freight", type: "money", pattern: /^(freight|delivery\s*charge|transport(ation)?(\s*charge)?)$/ },
  { key: "fees", label: "Fees", type: "money", pattern: /^(fee|fees|surcharge|other\s*charges)$/ },
  { key: "terms", label: "Terms", type: "text", pattern: /^(payment\s*)?terms$/ },
  { key: "vendor", label: "Vendor", type: "text", pattern: /^(vendor|supplier|sold\s*by|seller|distributor|remit\s*to|from|company)$/ },
  { key: "shipTo", label: "Delivered to", type: "text", pattern: /^(ship\s*to|deliver\s*to|delivered\s*to|site|station|store|location|destination)$/ },
  { key: "terminal", label: "Terminal", type: "text", pattern: /^(terminal|rack|origin)$/ },
  { key: "carrier", label: "Carrier", type: "text", pattern: /^(carrier|hauler|trucking)$/ },
  { key: "driver", label: "Driver", type: "text", pattern: /^driver(\s*name)?$/ },
  { key: "truck", label: "Truck #", type: "text", pattern: /^(truck|trailer|tractor|unit)\s*(no|number|#)?\.?$/ },
];

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const DATE_PATTERNS: RegExp[] = [
  /\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/,
  /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/,
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i,
  /\b(\d{1,2})[\s-](jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[\s-](\d{4}|\d{2})\b/i,
];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function validDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Returns yyyy-mm-dd for the first date in the text. US order (month/day) is assumed for 12/05/2026. */
export function parseDate(text: string): { value: string; raw: string } | null {
  for (const [index, pattern] of DATE_PATTERNS.entries()) {
    const m = text.match(pattern);
    if (!m) continue;
    let value: string | null = null;
    if (index === 0) value = validDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (index === 1) {
      const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      value = validDate(year, Number(m[1]), Number(m[2]));
    }
    if (index === 2) value = validDate(Number(m[3]), MONTHS[m[1]!.toLowerCase().slice(0, 3)] ?? 0, Number(m[2]));
    if (index === 3) {
      const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      value = validDate(year, MONTHS[m[2]!.toLowerCase().slice(0, 3)] ?? 0, Number(m[1]));
    }
    if (value) return { value, raw: m[0] };
  }
  return null;
}

/** Plain decimal string from "$15,678.60", "15678.6", "(12.00)". Returns null when the text is not a number. */
export function parseNumber(text: string): string | null {
  const m = text.trim().match(/^\(?-?\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\)?\s*(?:usd)?$/i);
  if (!m) return null;
  const negative = /^\(|^-/.test(text.trim());
  const value = `${m[1]!.replace(/,/g, "")}${m[2] ?? ""}`;
  return negative ? `-${value}` : value;
}

const NUMBER_TOKEN = /\(?-?\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?\)?|\(?-?\$?\d+(?:\.\d+)?\)?/g;

function slugKey(label: string): string {
  const words = label.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "field";
  return words.map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join("");
}

function cleanLabel(label: string): string {
  return label.replace(/\s+/g, " ").replace(/[\s.:]+$/, "").trim();
}

function classifyValue(raw: string, hinted: FieldValueType | null): { value: string; type: FieldValueType } {
  const trimmed = raw.trim();
  if (hinted === "date") {
    const d = parseDate(trimmed);
    if (d) return { value: d.value, type: "date" };
  }
  if (hinted === "money") {
    const token = trimmed.match(NUMBER_TOKEN)?.[0];
    const n = token ? parseNumber(token) : null;
    if (n) return { value: n, type: "money" };
  }
  if (hinted === "text") return { value: trimmed, type: "text" };
  const asDate = parseDate(trimmed);
  if (asDate && asDate.raw.length >= trimmed.length - 3) return { value: asDate.value, type: "date" };
  const gallons = trimmed.match(/^([\d,]+(?:\.\d+)?)\s*(gal|gals|gallons?)\b/i);
  if (gallons) return { value: gallons[1]!.replace(/,/g, ""), type: "gallons" };
  const asNumber = parseNumber(trimmed);
  if (asNumber) return { value: asNumber, type: trimmed.includes("$") || /\.\d{2}$/.test(trimmed) ? "money" : "number" };
  return { value: trimmed, type: "text" };
}

function knownLabel(label: string): KnownLabel | null {
  const normalized = label.toLowerCase().replace(/[:]/g, "").replace(/\s+/g, " ").trim();
  return KNOWN_LABELS.find((k) => k.pattern.test(normalized)) ?? null;
}

/** "Label: value" pairs. Several pairs can share one line: "Invoice #: 4410 Date: 12/15/2026". */
const PAIR_PATTERN = /([A-Za-z][A-Za-z0-9#./&'()\- ]{1,40}?)\s*:\s*(.*?)(?=\s+[A-Za-z][A-Za-z0-9#./&'()\- ]{1,40}?\s*:\s|$)/g;

/** "Invoice # 4410", "BOL No. 77812", "Account Number 55-102" without a colon. */
const ID_WITHOUT_COLON =
  /\b(invoice|inv|bol|bill of lading|ticket|account|acct|customer|po|license|licence|permit|load|manifest)\s*(?:no\.?|number|num|#)\s*:?\s*([A-Z0-9][A-Z0-9\-/]{2,})/gi;

const INVOICE_HYPHEN = /\b(?:invoice)\s*-\s*([A-Z0-9][A-Z0-9\-/]{2,})/gi;

/** "Invoice Date 12/15/2026", "Total Due $15,678.60" without a colon. */
const KNOWN_WITHOUT_COLON =
  /\b(invoice date|delivery date|due date|payment due|expiration date|expires|ship date|issue date|total due|amount due|balance due|grand total|invoice total|subtotal|sales tax)\s+(\$?[\d,]+(?:\.\d+)?|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|20\d{2}-\d{1,2}-\d{1,2})/gi;

function isProbablyLabel(label: string): boolean {
  const words = label.trim().split(/\s+/);
  if (words.length > 6) return false;
  if (!/[A-Za-z]{2}/.test(label)) return false;
  if (/^(https?|www|mailto)$/i.test(label.trim())) return false;
  // Codes such as INV-C22 or 4200 are values, not labels. Short numbers ("Line 2") are fine.
  if (words.some((w) => /[A-Za-z]\d|\d[A-Za-z]/.test(w) || /\d{3,}/.test(w))) return false;
  return true;
}

/** "Remit to Gulf Wholesale Invoice #" ends with a known label: keep the known part. */
function trimToKnownLabel(label: string): string {
  if (knownLabel(label)) return label;
  const words = label.trim().split(/\s+/);
  for (let take = Math.min(4, words.length - 1); take >= 1; take -= 1) {
    const tail = words.slice(words.length - take).join(" ");
    if (knownLabel(tail)) return tail;
  }
  return label;
}


function fuelLineItem(line: string): FoundLineItem | null {
  const grade = normalizeFuelGrade(line);
  const knownGrade = ["Regular", "Midgrade", "Premium", "Diesel", "E85", "Kerosene"].includes(grade);
  if (!knownGrade) return null;
  const gallonsMatch = line.match(/([\d,]+(?:\.\d+)?)\s*(?:gal|gals|gallons?|g)\b/i);
  const atMatch = line.match(/([\d,]+(?:\.\d+)?)\s*(?:gal|gals|gallons?)?\s*@\s*\$?\s*(\d+\.\d{2,5})/i);
  const tokens = [...line.matchAll(NUMBER_TOKEN)].map((m) => m[0]);
  const numbers = tokens.map((t) => ({ raw: t, value: parseNumber(t) })).filter((n): n is { raw: string; value: string } => n.value !== null);

  let gallons = gallonsMatch ? gallonsMatch[1]!.replace(/,/g, "") : atMatch ? atMatch[1]!.replace(/,/g, "") : null;
  if (!gallons) {
    const big = numbers.find((n) => Number(n.value) >= 100 && !/\.\d{2}$/.test(n.value));
    gallons = big?.value ?? null;
  }
  if (!gallons) return null;

  let unitPrice = atMatch ? atMatch[2]! : null;
  if (!unitPrice) {
    const priced = numbers.find((n) => /^\d{1,2}\.\d{3,5}$/.test(n.value) && Number(n.value) > 0.5 && Number(n.value) < 20);
    unitPrice = priced?.value ?? null;
  }
  // An address with a grade word ("Regular Station, 4200 Main St") is not a fuel line.
  if (!gallonsMatch && !atMatch && !unitPrice) return null;
  const moneyCandidates = numbers.filter((n) => /\.\d{2}$/.test(n.value) && n.value !== unitPrice && Number(n.value) >= Number(gallons) * 0.2);
  const amount = moneyCandidates.length ? moneyCandidates[moneyCandidates.length - 1]!.value : null;

  return {
    description: line.trim(),
    quantity: gallons,
    unit: "gal",
    unitPrice,
    amount,
    fuelGrade: grade,
    productCode: null,
    evidence: line.trim(),
  };
}

const PRODUCT_UNIT = /\b(cs|case|cases|ea|each|pk|pack|packs|bx|box|boxes|btl|bottles?|cans?|units?|ctn|cartons?|dz|dozen)\b/i;

function markdownTableProductItem(line: string): FoundLineItem | null {
  const cells = line.trim().slice(1, -1).split("|").map((c) => c.trim());
  if (cells.length < 3) return null;
  if (/\b(total|subtotal|tax|balance|amount due|freight|discount|change|cash|visa|mastercard|payment|gallonage|sales summary|sales information|gross amount|invoice amount|due date)\b/i.test(line)) {
    return null;
  }

  const moneyCells = cells
    .map((c) => (/^\(?-?\$?\s*\d{1,3}(?:,\d{3})*\.\d{2}\)?$|^\(?-?\$?\s*\d+\.\d{2}\)?$/.test(c) ? parseNumber(c) : null))
    .filter((v): v is string => v !== null);
  if (moneyCells.length === 0) return null;

  const codeCell = cells.find((c) => /^\d{8,14}$/.test(c) || /^[A-Z]{2,5}-[A-Z0-9-]{2,}$/.test(c));
  const unitCell = cells.find((c) => PRODUCT_UNIT.test(c) && c.length <= 16);
  const unitMatch = (unitCell ?? line).match(PRODUCT_UNIT);
  const numericQtyCell = cells.find((c) => /^\d{1,4}(?:\.\d+)?$/.test(c) && c !== codeCell);

  const textCells = cells.filter(
    (c) =>
      /[A-Za-z]{3}/.test(c) &&
      c !== unitCell &&
      !/^cost\s+\d/i.test(c) &&
      !/^(rc|cs|ea|pk|bx|btl|lp)$/i.test(c),
  );
  const bestDescCell = textCells.sort((a, b) => b.length - a.length)[0] ?? "";
  const description = bestDescCell.replace(/\s+/g, " ").trim();
  if (!description) return null;

  const amount = moneyCells[moneyCells.length - 1] ?? null;
  const unitPrice = moneyCells.length >= 2 ? moneyCells[moneyCells.length - 2]! : null;
  return {
    description,
    quantity: numericQtyCell ?? null,
    unit: unitMatch?.[1]?.toLowerCase().replace(/^cases?$/, "case").replace(/^cs$/, "case") ?? null,
    unitPrice,
    amount,
    fuelGrade: null,
    productCode: codeCell ?? null,
    evidence: line.trim(),
  };
}

function productLineItem(line: string): FoundLineItem | null {
  const trimmed = line.trim();
  if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
    return markdownTableProductItem(trimmed);
  }
  const tokens = [...line.matchAll(NUMBER_TOKEN)].map((m) => m[0]);
  if (tokens.length < 2) return null;
  const last = tokens[tokens.length - 1]!;
  if (!/\.\d{2}\)?$/.test(last)) return null;
  const words = line.replace(NUMBER_TOKEN, " ").replace(/[^A-Za-z ]+/g, " ").trim();
  if (words.replace(/\s+/g, "").length < 3) return null;
  if (/\b(total|subtotal|tax|balance|amount due|freight|discount|change|cash|visa|mastercard|payment)\b/i.test(line)) return null;

  const codeMatch = line.match(/\b(\d{8,14})\b/) ?? line.match(/\b([A-Z]{2,5}-[A-Z0-9-]{2,})\b/);
  const unitMatch = line.match(PRODUCT_UNIT);
  // Cases first: "Cola 24pk 5 cs" means 5 cases of a 24-pack, not 24.
  const qtyBeforeUnit =
    line.match(/\b(\d+(?:\.\d+)?)\s*(?:cs|case|cases)\b/i) ??
    line.match(/\b(\d+(?:\.\d+)?)\s+(?:ea|each|pk|pack|packs|bx|box|boxes|btl|bottles?|cans?|units?|ctn|cartons?|dz|dozen)\b/i);
  const unitWord = qtyBeforeUnit ? qtyBeforeUnit[0].replace(/^[\d.\s]+/, "") : unitMatch?.[1] ?? null;
  const amounts = tokens.map((t) => parseNumber(t)).filter((v): v is string => v !== null);
  const moneyValues = amounts.filter((v) => /\.\d{2}$/.test(v));
  const amount = moneyValues[moneyValues.length - 1] ?? null;
  const unitPrice = moneyValues.length >= 2 ? moneyValues[moneyValues.length - 2]! : null;
  const quantity =
    qtyBeforeUnit?.[1] ??
    amounts.find((v) => /^\d{1,4}$/.test(v) && v !== codeMatch?.[1]) ??
    null;
  const description = line
    .replace(codeMatch?.[0] ?? "", " ")
    .replace(NUMBER_TOKEN, " ")
    .replace(PRODUCT_UNIT, " ")
    .replace(/[@$x|]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!description) return null;
  return {
    description,
    quantity,
    unit: unitWord ? unitWord.toLowerCase().replace(/^cases?$/, "case").replace(/^cs$/, "case") : null,
    unitPrice,
    amount,
    fuelGrade: null,
    productCode: codeMatch?.[1] ?? null,
    evidence: line.trim(),
  };
}

function suggestKind(text: string, fuelLines: number, productLines: number): SuggestedDocumentKind {
  const lower = text.toLowerCase();
  const count = (re: RegExp) => (lower.match(re) ?? []).length;
  const fuelScore = count(/\b(gallons?|gals?|bill of lading|bol|diesel|unleaded|ulsd|rack|terminal|octane)\b/g) + fuelLines * 2;
  const invoiceScore = count(/\b(invoice|amount due|balance due|remit|payment terms)\b/g);
  const licenseScore = count(/\b(license|licence|permit|certificate|expir\w*|renewal|valid until)\b/g);
  const billScore = count(/\b(electric\w*|utility|utilities|water|sewer|kwh|service period|internet|statement|insurance|premium due|policy)\b/g) +
    count(/\bbill\b(?! of lading)/g);
  const productScore = count(/\b(cases?|upc|sku|item\s*#|qty|each|pack)\b/g) + productLines * 2;

  if (productScore >= 3 && !/\b(gallons?|gals?|ulsd|bill of lading)\b/i.test(text)) return "inventory_receipt";
  if (fuelScore >= 2) return invoiceScore > 0 ? "fuel_invoice" : "fuel_delivery";
  if (licenseScore >= 2) return "license";
  if (billScore >= 2) return "bill";
  if (productScore >= 3) return "inventory_receipt";
  if (licenseScore >= 1) return "license";
  if (billScore >= 1 || invoiceScore >= 1) return "bill";
  return "other";
}

export function findFields(text: string): FoundFields {
  const lines = text
    .split(/\n/)
    .map((l) => l.replace(/\f/g, "").replace(/^\s*#{1,6}\s+/, "").trimEnd())
    .filter((l) => {
      const t = l.trim();
      return t.length > 0 && !/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(t);
    });
  const fields: FoundField[] = [];
  const seen = new Set<string>();
  const add = (field: FoundField) => {
    if (!field.value || seen.has(field.key)) return;
    seen.add(field.key);
    fields.push(field);
  };
  const lineItems: FoundLineItem[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    const fuel = fuelLineItem(line);
    if (fuel) {
      lineItems.push(fuel);
      continue;
    }

    const segments = line.split(/\s{3,}|\t+|\s+\|\s+/).filter((s) => s.trim());
    let pairFound = false;
    for (const segment of segments) {
      for (const match of segment.matchAll(PAIR_PATTERN)) {
        const label = trimToKnownLabel(cleanLabel(match[1] ?? ""));
        const rawValue = (match[2] ?? "").trim();
        if (!rawValue || !isProbablyLabel(label)) continue;
        const known = knownLabel(label);
        const { value, type } = classifyValue(rawValue, known?.type ?? null);
        add({ key: known?.key ?? slugKey(label), label, value, type, evidence: line.trim() });
        pairFound = true;
      }
    }

    for (const match of line.matchAll(ID_WITHOUT_COLON)) {
      const known = knownLabel(`${match[1]} #`);
      if (known) add({ key: known.key, label: `${match[1]} #`, value: match[2]!, type: "text", evidence: line.trim() });
      pairFound = true;
    }
    for (const match of line.matchAll(INVOICE_HYPHEN)) {
      add({ key: "invoiceNumber", label: "Invoice #", value: match[1]!, type: "text", evidence: line.trim() });
      pairFound = true;
    }
    for (const match of line.matchAll(KNOWN_WITHOUT_COLON)) {
      const known = knownLabel(match[1]!);
      if (!known) continue;
      const { value, type } = classifyValue(match[2]!, known.type);
      add({ key: known.key, label: match[1]!, value, type, evidence: line.trim() });
      pairFound = true;
    }

    if (!pairFound && !line.trim().startsWith("|")) {
      const cleaned = cleanLabel(line);
      const standalone = !/^(invoice|bill of lading|delivery ticket|ticket|receipt|statement|permit|license)$/i.test(cleaned)
        ? knownLabel(cleaned)
        : null;
      const nextLine = lines[idx + 1]?.trim() ?? "";
      const nextHasLabel =
        nextLine.includes(":") ||
        new RegExp(ID_WITHOUT_COLON.source, "i").test(nextLine) ||
        new RegExp(KNOWN_WITHOUT_COLON.source, "i").test(nextLine);
      if (standalone && nextLine && nextLine.length <= 48 && !nextHasLabel && !knownLabel(cleanLabel(nextLine)) && !nextLine.startsWith("|")) {
        const { value, type } = classifyValue(nextLine, standalone.type);
        if (value && (type !== "text" || /[A-Za-z0-9]{2}/.test(value))) {
          add({ key: standalone.key, label: cleaned, value, type, evidence: `${line.trim()} ${nextLine}` });
          pairFound = true;
        }
      }
    }

    if (!pairFound) {
      const product = productLineItem(line);
      if (product) lineItems.push(product);
    }
  }

  // A bare reference such as "BOL-7788" or "INV-C22" with no label.
  if (!seen.has("bolReference")) {
    // The code must contain a digit, so the words "BOL Ref" are never read as a reference.
    const bol = text.match(/\b(BOL[-#\s]?(?=[A-Z0-9-]*\d)[A-Z0-9-]{2,})\b/);
    if (bol) add({ key: "bolReference", label: "Ticket / BOL #", value: bol[1]!.toUpperCase().replace(/\s/, "-"), type: "text", evidence: bol[0] });
  }
  if (!seen.has("invoiceNumber")) {
    const inv = text.match(/\b(INV[-#]?(?=[A-Z0-9-]*\d)[A-Z0-9-]{2,})\b/);
    if (inv) add({ key: "invoiceNumber", label: "Invoice #", value: inv[1]!, type: "text", evidence: inv[0] });
  }
  // A date with no label is kept as the document date.
  if (!["documentDate", "invoiceDate", "deliveryDate", "dueDate", "expiryDate", "issueDate"].some((k) => seen.has(k))) {
    const date = parseDate(text);
    if (date) add({ key: "documentDate", label: "Date", value: date.value, type: "date", evidence: date.raw });
  }
  // A total with no label: "Amount: $1420.50" is caught above. "Total $1,420.50" is caught here.
  if (!seen.has("total")) {
    const total = text.match(/\b(?:total|amount)\b[^\n$\d]{0,12}\$?\s*([\d,]+\.\d{2})/i);
    if (total) add({ key: "total", label: "Total", value: total[1]!.replace(/,/g, ""), type: "money", evidence: total[0] });
  }
  // One of the first lines of a supplier document is usually the company name.
  if (!seen.has("vendor")) {
    const TITLE = /^(invoice|tax invoice|bill of lading|delivery ticket|delivery receipt|statement|receipt|bill|page \d+.*|original|copy|customer copy)$/i;
    const first = lines.slice(0, 4).map((l) => l.trim()).find(
      (l) => l.length >= 3 && l.length <= 60 && !l.includes(":") && /[A-Za-z]{3}/.test(l) && !TITLE.test(l) && !parseDate(l) && !/\d{3,}/.test(l),
    );
    if (first) add({ key: "vendor", label: "From (top of page)", value: first, type: "text", evidence: first });
  }

  const fuelLineCount = lineItems.filter((li) => li.fuelGrade).length;
  const productLineCount = lineItems.length - fuelLineCount;
  return {
    kind: suggestKind(text, fuelLineCount, productLineCount),
    fields: fields.slice(0, 60),
    lineItems,
  };
}
