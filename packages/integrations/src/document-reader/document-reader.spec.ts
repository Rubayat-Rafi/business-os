import { createCanvas } from "@napi-rs/canvas";
import { afterAll, describe, expect, it } from "vitest";
import { findFields, parseDate, parseNumber } from "./find-fields.js";
import { extractOcrStructuredData } from "./ocr-tables.js";
import { resolvePythonOcrConfig, shutdownPythonOcr } from "./python-ocr.js";
import { prepareUpload, readDocument } from "./read-document.js";

// All documents below are synthetic. They copy the layout of common supplier paperwork, not real records.

const fuelTicket = `GULF WHOLESALE FUEL
DELIVERY TICKET
Bill of Lading: BOL-77812
Delivery Date: 12/12/2026   Time: 10:42 AM
Delivered To: Star Mike #03
Driver: J. Ortiz   Truck #: 114
Regular 87   4,200 gal   @ $2.485
Diesel   1,800 gal   @ $2.912`;

const fuelInvoice = `Gulf Wholesale Fuel LLC
INVOICE
Invoice #: INV-4410   Invoice Date: 12/15/2026
Account #: 55-102   Terms: Net 10
Due Date: 12/25/2026
BOL Ref: BOL-77812
REG 87   4200   3.0000   12,600.00
ULSD   1800   2.9120   5,241.60
Freight: $84.00
Total Due: $17,925.60`;

const powerBill = `Bayou Power & Light
Electricity Bill
Account Number: 8841-2203
Service Period: Nov 10, 2026 - Dec 9, 2026
Amount Due: $1,420.50
Due Date: Dec 28, 2026`;

const license = `STATE OF LOUISIANA
Retail Liquor Permit
Permit No: RL-22931
Issued To: Star Mike #04
Issue Date: 01/01/2026
Expiration Date: 12/31/2026`;

const beverageInvoice = `Crescent Beverage Distributors
Invoice No. 99812
Date: 12/11/2026
049000028911   Cola 20oz 24pk   5 cs   $18.50   $92.50
012000161155   Lemon Lime 12oz 12pk   3 cs   $9.75   $29.25
Subtotal: $121.75
Total: $121.75`;

function field(text: string, key: string) {
  return findFields(text).fields.find((f) => f.key === key)?.value;
}

describe("parseDate and parseNumber", () => {
  it("reads the date formats on US paperwork", () => {
    expect(parseDate("12/15/2026")?.value).toBe("2026-12-15");
    expect(parseDate("Dec 28, 2026")?.value).toBe("2026-12-28");
    expect(parseDate("2026-12-12")?.value).toBe("2026-12-12");
    expect(parseDate("31-Dec-2026")?.value).toBe("2026-12-31");
    expect(parseDate("13/45/2026")).toBeNull();
  });
  it("reads money without losing cents", () => {
    expect(parseNumber("$15,678.60")).toBe("15678.60");
    expect(parseNumber("(12.00)")).toBe("-12.00");
    expect(parseNumber("4,200")).toBe("4200");
    expect(parseNumber("BOL-1")).toBeNull();
  });
});

describe("findFields", () => {
  it("reads a fuel delivery ticket with two grades", () => {
    const found = findFields(fuelTicket);
    expect(found.kind).toBe("fuel_delivery");
    expect(field(fuelTicket, "bolReference")).toBe("BOL-77812");
    expect(field(fuelTicket, "deliveryDate")).toBe("2026-12-12");
    expect(field(fuelTicket, "driver")).toBe("J. Ortiz");
    expect(field(fuelTicket, "shipTo")).toBe("Star Mike #03");
    expect(field(fuelTicket, "vendor")).toBe("GULF WHOLESALE FUEL");
    expect(found.lineItems).toEqual([
      expect.objectContaining({ fuelGrade: "Regular", quantity: "4200", unitPrice: "2.485" }),
      expect.objectContaining({ fuelGrade: "Diesel", quantity: "1800", unitPrice: "2.912" }),
    ]);
  });

  it("reads a fuel invoice, its table rows and its totals", () => {
    const found = findFields(fuelInvoice);
    expect(found.kind).toBe("fuel_invoice");
    expect(field(fuelInvoice, "invoiceNumber")).toBe("INV-4410");
    expect(field(fuelInvoice, "invoiceDate")).toBe("2026-12-15");
    expect(field(fuelInvoice, "dueDate")).toBe("2026-12-25");
    expect(field(fuelInvoice, "accountNumber")).toBe("55-102");
    expect(field(fuelInvoice, "freight")).toBe("84.00");
    expect(field(fuelInvoice, "total")).toBe("17925.60");
    expect(field(fuelInvoice, "vendor")).toBe("Gulf Wholesale Fuel LLC");
    expect(field(fuelInvoice, "bolReference")).toBe("BOL-77812");
    expect(findFields("BOL Ref: pending").fields.find((f) => f.key === "bolReference")?.value).toBe("pending");
    expect(findFields("See BOL Ref below").fields.find((f) => f.key === "bolReference")).toBeUndefined();
    expect(found.lineItems).toEqual([
      expect.objectContaining({ fuelGrade: "Regular", quantity: "4200", unitPrice: "3.0000", amount: "12600.00" }),
      expect.objectContaining({ fuelGrade: "Diesel", quantity: "1800", unitPrice: "2.9120", amount: "5241.60" }),
    ]);
  });

  it("keeps labels it does not know under the document's own name", () => {
    const found = findFields(powerBill);
    expect(found.kind).toBe("bill");
    expect(field(powerBill, "total")).toBe("1420.50");
    expect(field(powerBill, "dueDate")).toBe("2026-12-28");
    expect(field(powerBill, "accountNumber")).toBe("8841-2203");
    const period = found.fields.find((f) => f.label === "Service Period");
    expect(period?.value).toContain("Nov 10, 2026");
  });

  it("reads a license with its expiry date", () => {
    const found = findFields(license);
    expect(found.kind).toBe("license");
    expect(field(license, "licenseNumber")).toBe("RL-22931");
    expect(field(license, "expiryDate")).toBe("2026-12-31");
    expect(field(license, "issueDate")).toBe("2026-01-01");
  });

  it("reads product lines with codes and case counts", () => {
    const found = findFields(beverageInvoice);
    expect(found.kind).toBe("inventory_receipt");
    expect(field(beverageInvoice, "invoiceNumber")).toBe("99812");
    expect(found.lineItems[0]).toEqual(
      expect.objectContaining({ productCode: "049000028911", quantity: "5", unit: "case", unitPrice: "18.50", amount: "92.50" }),
    );
    expect(found.lineItems).toHaveLength(2);
  });

  it("parses Docling Markdown tables, headings, stacked labels, and pipe-separated OCR rows", () => {
    const markdown = `## NOLA TOBACCO LLC
INVOICE-55988
DATE 12/08/2026
Cust#: 207117  |  License #: B.26.0090012519-BL
INVOICE NO.
8001166530
| ACTIVITY | QTY | RATE | AMOUNT |
|---|---:|---:|---:|
| CANS SOFT DRINKS Coke 5 Diet | 12 | 13.00 | 156.00 |
| 20oz SOFT DRINKS Coke Zero | 4 | 32.99 | 131.96 |`;
    const found = findFields(markdown);
    expect(found.kind).toBe("inventory_receipt");
    expect(found.fields.find((f) => f.key === "vendor")?.value).toBe("NOLA TOBACCO LLC");
    expect(found.fields.find((f) => f.key === "invoiceNumber")?.value).toBe("55988");
    expect(found.fields.find((f) => f.key === "accountNumber")?.value).toBe("207117");
    expect(found.fields.find((f) => f.key === "licenseNumber")?.value).toBe("B.26.0090012519-BL");
    expect(found.lineItems).toHaveLength(2);
    expect(found.lineItems[0]).toEqual(
      expect.objectContaining({ quantity: "12", unitPrice: "13.00", amount: "156.00" }),
    );
  });

  it("returns nothing it cannot see", () => {
    const found = findFields("Thank you for your business");
    expect(found.fields.filter((f) => f.key !== "vendor")).toEqual([]);
    expect(found.lineItems).toEqual([]);
    expect(found.kind).toBe("other");
  });
});

function buildScannedPdfWithGarbageText(jpeg: Buffer, width: number, height: number, garbageText: string): Buffer {
  const safeText = garbageText.replace(/[()\\]/g, " ");
  const content = Buffer.from(
    `q\n${width} 0 0 ${height} 0 0 cm\n/Im0 Do\nQ\nBT\n/F1 10 Tf\n20 20 Td\n(${safeText}) Tj\nET\n`,
    "ascii",
  );
  const objects: Buffer[] = [
    Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "ascii"),
    Buffer.from("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n", "ascii"),
    Buffer.from(
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 4 0 R >> /Font << /F1 6 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
      "ascii",
    ),
    Buffer.concat([
      Buffer.from(
        `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
        "ascii",
      ),
      jpeg,
      Buffer.from("\nendstream\nendobj\n", "ascii"),
    ]),
    Buffer.concat([
      Buffer.from(`5 0 obj\n<< /Length ${content.length} >>\nstream\n`, "ascii"),
      content,
      Buffer.from("\nendstream\nendobj\n", "ascii"),
    ]),
    Buffer.from("6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n", "ascii"),
  ];
  const header = Buffer.from("%PDF-1.4\n", "ascii");
  const chunks: Buffer[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;
  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += obj.length;
  }
  const xrefStart = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  xrefLines.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
  chunks.push(Buffer.from(xrefLines.join(""), "ascii"));
  return Buffer.concat(chunks);
}

describe("readDocument", () => {
  afterAll(() => {
    shutdownPythonOcr();
  });
  it("reads a photo with local OCR", async () => {
    const canvas = createCanvas(900, 300);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 900, 300);
    ctx.fillStyle = "#000";
    ctx.font = "30px sans-serif";
    ctx.fillText("Bill of Lading: BOL-55120", 30, 60);
    ctx.fillText("Diesel 1,500 gal @ $2.950", 30, 130);
    const reading = await readDocument({ bytes: canvas.toBuffer("image/png"), mimeType: "image/png", fileName: "ticket.png" });
    expect(reading.method).toBe("image_ocr");
    expect(reading.text).toContain("BOL-55120");
    const found = findFields(reading.text);
    expect(found.lineItems[0]).toEqual(expect.objectContaining({ fuelGrade: "Diesel", quantity: "1500", unitPrice: "2.950" }));
  }, 60000);

  it("reads plain text sent as a PDF", async () => {
    const reading = await readDocument({
      bytes: Buffer.from("BOL-7788 3200 GAL diesel @ $2.75 2026-12-12"),
      mimeType: "application/pdf",
      fileName: "ticket.pdf",
    });
    expect(reading.method).toBe("plain_text");
    expect(reading.text).toContain("BOL-7788");
  });

  it("reads a phone photo stored sideways with an orientation tag", async () => {
    // The camera stores the picture turned a quarter turn and adds EXIF orientation 6. Viewers turn it upright.
    const canvas = createCanvas(300, 900);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 300, 900);
    ctx.translate(0, 900);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "#000";
    ctx.font = "30px sans-serif";
    ctx.fillText("Bill of Lading: BOL-66231", 30, 60);
    ctx.fillText("Regular 2,000 gal @ $2.500", 30, 130);
    const jpeg = canvas.toBuffer("image/jpeg", 92);
    const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
    const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
    const app1 = Buffer.from([0xff, 0xe1, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff, ...payload]);
    const photo = Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
    const reading = await readDocument({ bytes: photo, mimeType: "image/jpeg", fileName: "IMG_2041.JPG" });
    expect(reading.method).toBe("image_ocr");
    expect(reading.text).toContain("BOL-66231");
  }, 60000);

  it("explains a HEIC photo it cannot open instead of guessing", async () => {
    const reading = await readDocument({ bytes: Buffer.from([0, 1, 2]), mimeType: "image/heic", fileName: "IMG_0001.HEIC" });
    expect(reading.method).toBe("unreadable");
    expect(reading.warnings[0]).toContain("HEIC");
  });

  it("stores every file other than HEIC exactly as uploaded", async () => {
    const bytes = Buffer.from("%PDF-1.4 sample");
    const prepared = await prepareUpload({ bytes, mimeType: "application/pdf", fileName: "invoice.pdf" });
    expect(prepared.convertedFrom).toBeNull();
    expect(prepared.fileName).toBe("invoice.pdf");
    expect(Buffer.from(prepared.bytes).equals(bytes)).toBe(true);
    const broken = await prepareUpload({ bytes: Buffer.from([0, 1, 2]), mimeType: "image/heic", fileName: "IMG_0002.HEIC" });
    expect(broken.convertedFrom).toBeNull();
    expect(broken.fileName).toBe("IMG_0002.HEIC");
  });

  it("uses Python OCR on scanned PDFs even when a broken embedded text layer is present", async () => {
    const cfg = resolvePythonOcrConfig();
    if (!cfg.pythonPath || !cfg.scriptPath) return;

    const canvas = createCanvas(900, 420);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 900, 420);
    ctx.fillStyle = "#000";
    ctx.font = "bold 28px sans-serif";
    ctx.fillText("GULF WHOLESALE DISTRIBUTORS", 40, 70);
    ctx.font = "24px sans-serif";
    ctx.fillText("Invoice No. 88412", 40, 140);
    ctx.fillText("Invoice Date: 12/13/2026", 40, 190);
    ctx.fillText("Total Due: $1,250.00", 40, 240);
    const pdfBytes = buildScannedPdfWithGarbageText(
      canvas.toBuffer("image/jpeg", 95),
      900,
      420,
      "IHUENTOHY UOLUHE STATE PARlSH broken scanner layer words enough to fool length checks",
    );

    const reading = await readDocument({
      bytes: pdfBytes,
      mimeType: "application/pdf",
      fileName: "scanned-with-bad-layer.pdf",
    });
    expect(reading.method).toBe("pdf_ocr");
    expect(reading.text).toContain("88412");
    expect(reading.text).toContain("1,250.00");
    expect(reading.text).not.toContain("IHUENTOHY");
    const found = findFields(reading.text);
    expect(found.fields.find((f) => f.key === "invoiceNumber")?.value).toBe("88412");
    expect(found.fields.find((f) => f.key === "total")?.value).toBe("1250.00");
  }, 120000);

  it("extracts Docling Markdown tables and columns into structured OCR rows", () => {
    const structured = extractOcrStructuredData({
      method: "pdf_ocr",
      pages: 1,
      ocrConfidence: 97,
      warnings: [],
      text: `## ACME BEVERAGE DIST\nInvoice No. 44910\nInvoice Date: 12/14/2026\nTotal: $224.00\n| ITEM NO. | DESCRIPTION | UPC | QTY | UOM | UNIT PRICE | NET COST |\n|---|---|---|---:|---|---:|---:|\n| 101 | SODA CASE 24PK | 049000028911 | 10 | CS | $12.40 | $124.00 |\n| 102 | WATER 1L 12PK | 012000161155 | 5 | CS | $20.00 | $100.00 |`,
      pageReadings: [
        {
          page: 1,
          method: "pdf_ocr",
          confidence: 97,
          text: `## ACME BEVERAGE DIST\nInvoice No. 44910\nInvoice Date: 12/14/2026\nTotal: $224.00\n| ITEM NO. | DESCRIPTION | UPC | QTY | UOM | UNIT PRICE | NET COST |\n|---|---|---|---:|---|---:|---:|\n| 101 | SODA CASE 24PK | 049000028911 | 10 | CS | $12.40 | $124.00 |\n| 102 | WATER 1L 12PK | 012000161155 | 5 | CS | $20.00 | $100.00 |`,
        },
      ],
    });
    expect(structured.vendor).toBe("ACME BEVERAGE DIST");
    expect(structured.referenceNumber).toBe("44910");
    expect(structured.total).toBe("224.00");
    expect(structured.detectedTables).toHaveLength(1);
    expect(structured.detectedTables[0]!.headers).toContain("UPC");
    expect(structured.lineItems).toHaveLength(2);
    expect(structured.lineItems[0]).toEqual(
      expect.objectContaining({
        code: "101",
        description: "SODA CASE 24PK",
        quantity: "10",
        unit: "CS",
        unitPrice: "12.40",
        amount: "124.00",
      }),
    );
  });
});
