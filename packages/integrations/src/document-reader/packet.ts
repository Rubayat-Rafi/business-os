import { findFields, type FoundFields } from "./find-fields.js";
import type { DocumentReading } from "./read-document.js";

export interface DocumentGroup extends FoundFields {
  pages: number[];
  text: string;
  warnings: string[];
}
/** Boundaries are suggestions. Continuation pages remain attached to the preceding invoice. */
export function groupDocument(reading: DocumentReading, starts: number[] = []): DocumentGroup[] {
  const pages = reading.pageReadings ?? reading.text.split("\f").map((text, i) => ({ page: i + 1, text }));
  const groups: DocumentGroup[] = [];
  let lastId = "";
  for (const page of pages) {
    const match = page.text.match(/\b(?:invoice|inv)\s*(?:#|no\.?|number)\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]*\d[A-Z0-9/-]*)/i);
    const id = match?.[1] ?? "";
    // Digital fuel invoices often put the number on a separate row. Every explicit page 1 starts a draft.
    const firstPage = /page\s+1\s+(?:of|\/)\s+\d/i.test(page.text);
    if (!groups.length || starts.includes(page.page) || (starts.length === 0 && ((id && id !== lastId) || firstPage))) {
      groups.push({ pages: [], text: "", warnings: [], kind: "other", fields: [], lineItems: [] });
    }
    const group = groups[groups.length - 1]!;
    group.pages.push(page.page);
    group.text += page.text + "\n";
    if (id) lastId = id;
  }
  for (const group of groups) {
    Object.assign(group, findFields(group.text));
    if (group.pages.length > 1) group.warnings.push("Check that these pages belong to one document.");
    group.warnings.push("Confirm the store, source values and all totals before approving.");
  }
  return groups;
}
