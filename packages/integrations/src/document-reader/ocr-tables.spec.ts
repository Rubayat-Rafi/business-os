import { describe, expect, it } from "vitest";
import { extractOcrStructuredData, parseDistributorBarcodeLines } from "./ocr-tables.js";

describe("parseDistributorBarcodeLines", () => {
  it("extracts Southern Glazer lines with 11/12-digit UPC normalization, derived case counts, OCR dollar typos, and out-of-stock cutoff", () => {
    const samplePage = `
SOUTHERN GLAZER'S OF LA
INVOICE NO. 8001304112
ITEM NO. CASES BTLS SIZE UNITS DESCRIPTION UPC CODE UNIT PRICE DISCOUNT NET COST BOTTLE COST
680861 f cs 750ML 6 ASTRAL TEQUILA BLANCO 80 88076186958 $105.54 $ 9.60 $ 9.60 $ 95.94 $ 15.99
350623 Ylti I cs I 200ML I 24 HENNESSY COGNAC VS 80 FLASK 88110150525 S 288.96 S 58.80 S 23520 S 920.64 S9.59
402745 __ 1kYI ~ I cs I 750ML I 6 JOHNNIE WALKER BLUE 80 088110070052 S 1,074.00 S 174.00 S 522.00 S 2,700.00 S 150.00
512412 r1"2) cs 750ML 12 WILD TURKEY BBN 101 721059897501 $ 239.90 $ 9.60 $ 19.20 $ 460.60 $ 19.19
656914 (212a cs 750ML 12 WILD TURKEY BBN 8 YR 101 721059003872 $ 431.90 $ 863.80 $ 35.99
~EMPORARILY OUT OF STOCK PLEASE REORDER
664495 cs 750ML 6 BAILEYS IRISH CREAM 34 W/COUPEGLSS 2
`.trim();

    const rows = parseDistributorBarcodeLines([{ page: 1, text: samplePage }]);
    expect(rows).toHaveLength(5);

    expect(rows[0]).toMatchObject({
      code: "680861",
      upc: "088076186958",
      size: "750ML",
      casePackSize: "6",
      quantity: "1",
      unitPrice: "105.54",
      amount: "95.94",
      bottleCost: "15.99",
    });

    // Pen-obscured case count derived from 920.64 / (24 * 9.59) = 4, and S 288.96 OCR typo handled
    expect(rows[1]).toMatchObject({
      code: "350623",
      upc: "088110150525",
      size: "200ML",
      casePackSize: "24",
      quantity: "4",
      unitPrice: "288.96",
      discount: "235.20",
      amount: "920.64",
      bottleCost: "9.59",
    });

    // 2700.00 / (6 * 150.00) = 3 cases
    expect(rows[2]).toMatchObject({
      code: "402745",
      upc: "088110070052",
      size: "750ML",
      casePackSize: "6",
      quantity: "3",
      unitPrice: "1074.00",
      amount: "2700.00",
      bottleCost: "150.00",
    });

    // 460.60 / (12 * 19.19) = 2 cases
    expect(rows[3]).toMatchObject({
      code: "512412",
      upc: "721059897501",
      quantity: "2",
      casePackSize: "12",
    });

    // 863.80 / (12 * 35.99) = 2 cases (no discount column, 3 prices)
    expect(rows[4]).toMatchObject({
      code: "656914",
      upc: "721059003872",
      quantity: "2",
      unitPrice: "431.90",
      amount: "863.80",
      bottleCost: "35.99",
    });

    // Out-of-stock block excluded
    expect(rows.some((r) => r.description.includes("BAILEYS"))).toBe(false);
  });

  it("sets documentKind to inventory_receipt when distributor barcode lines are found", () => {
    const res = extractOcrStructuredData({
      method: "pdf_text",
      text: "680861 cs 750ML 6 ASTRAL TEQUILA BLANCO 80 88076186958 $105.54 $9.60 $9.60 $95.94 $15.99",
      pages: 1,
      ocrConfidence: null,
      warnings: [],
      pageReadings: [
        {
          page: 1,
          method: "pdf_text",
          confidence: null,
          text: "680861 cs 750ML 6 ASTRAL TEQUILA BLANCO 80 88076186958 $105.54 $9.60 $9.60 $95.94 $15.99",
        },
      ],
    });
    expect(res.documentKind).toBe("inventory_receipt");
    expect(res.lineItems).toHaveLength(1);
    expect(res.lineItems[0]?.upc).toBe("088076186958");
  });
});
