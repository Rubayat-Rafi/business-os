import { TextractClient, AnalyzeExpenseCommand } from "@aws-sdk/client-textract";
import type { DocumentGroup } from "./packet.js";
import type { FoundField, FoundLineItem } from "./find-fields.js";

/** Each request is one rendered page. No document is sent unless explicitly enabled. */
export async function managedExpense(bytes: Uint8Array, mimeType: string, maxPages: number): Promise<DocumentGroup[]> {
  const client = new TextractClient({ region: process.env.AWS_REGION ?? "us-west-2", maxAttempts: 2 });
  const pages: Uint8Array[] = [];
  if (mimeType === "application/pdf") {
    const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > maxPages) throw new Error("Packet exceeds the configured paid page limit");
    for (let i = 1; i <= pdf.numPages; i++) pages.push(await renderPageAsImage(pdf, i, { canvasImport: () => import("@napi-rs/canvas"), scale: 2 }));
  } else {
    pages.push(bytes);
  }
  const groups: DocumentGroup[] = [];
  const keys: Record<string, string> = { INVOICE_RECEIPT_ID: "invoiceNumber", INVOICE_RECEIPT_DATE: "invoiceDate", DUE_DATE: "dueDate", VENDOR_NAME: "vendor", RECEIVER_ADDRESS: "shipTo", TOTAL: "total", SUBTOTAL: "subtotal", TAX: "tax", SHIPPING_HANDLING_CHARGE: "freight" };
  try {
    for (let i = 0; i < pages.length; i++) {
      if (pages[i]!.length > 10 * 1024 * 1024) throw new Error("Rendered page exceeds Textract size limit");
      const result = await client.send(new AnalyzeExpenseCommand({ Document: { Bytes: pages[i] } }), { abortSignal: AbortSignal.timeout(60000) });
      for (const expense of result.ExpenseDocuments ?? []) {
        const fields: FoundField[] = [];
        for (const f of expense.SummaryFields ?? []) {
          const key = keys[f.Type?.Text ?? ""], value = f.ValueDetection?.Text;
          if (key && value) fields.push({ key, label: key, value, type: "text", evidence: `Page ${i + 1} · ${f.LabelDetection?.Text ?? f.Type?.Text} · ${value} · confidence ${f.ValueDetection?.Confidence ?? "unknown"}` });
        }
        const lineItems: FoundLineItem[] = [];
        for (const table of expense.LineItemGroups ?? []) for (const row of table.LineItems ?? []) {
          const values = Object.fromEntries((row.LineItemExpenseFields ?? []).map(f => [f.Type?.Text, f.ValueDetection?.Text]));
          lineItems.push({ description: values.ITEM ?? values.EXPENSE_ROW ?? "", quantity: values.QUANTITY ?? null, unit: null, unitPrice: values.UNIT_PRICE ?? null, amount: values.PRICE ?? null, productCode: values.PRODUCT_CODE ?? null, fuelGrade: null, evidence: `Page ${i + 1} · ${values.EXPENSE_ROW ?? JSON.stringify(values)}` });
        }
        const id = fields.find(f => f.key === "invoiceNumber")?.value;
        const prev = groups[groups.length - 1];
        if (prev && (!id || prev.fields.find(f => f.key === "invoiceNumber")?.value === id)) {
          prev.pages.push(i + 1); prev.lineItems.push(...lineItems);
          for (const field of fields) {
            const at = prev.fields.findIndex(f => f.key === field.key);
            if (at < 0) prev.fields.push(field);
            else if (["total", "subtotal", "tax"].includes(field.key)) prev.fields[at] = field;
          }
        } else groups.push({ pages: [i + 1], text: "", kind: "inventory_receipt", fields, lineItems, warnings: ["Confirm page grouping, totals, pack sizes and store before approving."] });
      }
      if (!(result.ExpenseDocuments?.length)) groups.push({ pages: [i + 1], text: "", kind: "other", fields: [], lineItems: [], warnings: ["No expense identified on this page. Review the original."] });
    }
    return groups;
  } finally { client.destroy(); }
}
