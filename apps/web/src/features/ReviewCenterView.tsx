import { InvoiceLinesEditor } from "../components/InvoiceLinesEditor.tsx";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { PdfDropSave } from "../components/PdfDropSave.tsx";
import { SourcePreviewPanel } from "../components/SourcePreviewPanel.tsx";
import { Badge, Empty, ListSkeleton, TableSkeleton, dateTime, storeLabel, type Tone } from "../components/ui.tsx";

type Kind =
  | "fuel_delivery"
  | "fuel_invoice"
  | "inventory_receipt"
  | "utility_bill"
  | "license"
  | "insurance_permit"
  | "general_document";

const KINDS: Array<{ key: Kind; label: string }> = [
  { key: "fuel_delivery", label: "Fuel delivery ticket" },
  { key: "fuel_invoice", label: "Fuel invoice" },
  { key: "inventory_receipt", label: "Stock delivery or receipt" },
  { key: "utility_bill", label: "Bill" },
  { key: "license", label: "License or permit" },
  { key: "insurance_permit", label: "Insurance" },
  { key: "general_document", label: "Other document" },
];

const KIND_LABEL: Record<string, string> = Object.fromEntries(KINDS.map((k) => [k.key, k.label]));

function moduleFor(kind: Kind): "fuel_delivery" | "fuel_invoice" | "inventory_receipt" | "document" {
  if (kind === "fuel_delivery" || kind === "fuel_invoice" || kind === "inventory_receipt") return kind;
  return "document";
}

interface FieldDef {
  key: string;
  label: string;
  type: "text" | "date" | "money";
}

/** The values each kind of paper needs. Anything else read from the file is listed below them. */
const KEY_FIELDS: Record<Kind, FieldDef[]> = {
  fuel_delivery: [
    { key: "vendor", label: "Vendor", type: "text" },
    { key: "bolReference", label: "Ticket or BOL number", type: "text" },
    { key: "deliveryDate", label: "Delivery date", type: "date" },
  ],
  fuel_invoice: [
    { key: "vendor", label: "Vendor", type: "text" },
    { key: "invoiceNumber", label: "Invoice number", type: "text" },
    { key: "invoiceDate", label: "Invoice date", type: "date" },
    { key: "deliveryDate", label: "Delivery date", type: "date" },
    { key: "bolReference", label: "Ticket or BOL number", type: "text" },
    { key: "dueDate", label: "Due date", type: "date" },
    { key: "tax", label: "Taxes", type: "money" },
    { key: "freight", label: "Freight", type: "money" },
    { key: "fees", label: "Other fees", type: "money" },
    { key: "total", label: "Invoice total", type: "money" },
  ],
  inventory_receipt: [
    { key: "vendor", label: "Vendor", type: "text" },
    { key: "invoiceNumber", label: "Invoice or receipt number", type: "text" },
    { key: "deliveryDate", label: "Delivery date", type: "date" },
    { key: "total", label: "Total", type: "money" },
  ],
  utility_bill: [
    { key: "vendor", label: "From", type: "text" },
    { key: "accountNumber", label: "Account number", type: "text" },
    { key: "invoiceNumber", label: "Bill number", type: "text" },
    { key: "invoiceDate", label: "Bill date", type: "date" },
    { key: "dueDate", label: "Due date", type: "date" },
    { key: "total", label: "Amount due", type: "money" },
  ],
  license: [
    { key: "vendor", label: "Issued by", type: "text" },
    { key: "licenseNumber", label: "License number", type: "text" },
    { key: "issueDate", label: "Issued", type: "date" },
    { key: "expiryDate", label: "Expires", type: "date" },
    { key: "dueDate", label: "Renewal due", type: "date" },
    { key: "total", label: "Fee", type: "money" },
  ],
  insurance_permit: [
    { key: "vendor", label: "Insurer", type: "text" },
    { key: "licenseNumber", label: "Policy number", type: "text" },
    { key: "issueDate", label: "Starts", type: "date" },
    { key: "expiryDate", label: "Expires", type: "date" },
    { key: "dueDate", label: "Payment due", type: "date" },
    { key: "total", label: "Premium", type: "money" },
  ],
  general_document: [
    { key: "vendor", label: "From", type: "text" },
    { key: "invoiceNumber", label: "Reference number", type: "text" },
    { key: "documentDate", label: "Date", type: "date" },
    { key: "dueDate", label: "Due date", type: "date" },
    { key: "expiryDate", label: "Expires", type: "date" },
    { key: "total", label: "Amount", type: "money" },
  ],
};

const READ_METHOD: Record<string, string> = {
  openai: "Read with OpenAI. Verify the values against the original",
  pdf_text: "Read from the PDF text",
  pdf_ocr: "Scanned PDF, read with OCR",
  image_ocr: "Photo, read with OCR",
  plain_text: "Read from the text file",
  unreadable: "No text could be read. Type the values next to the file.",
};

interface FoundField {
  key: string;
  label: string;
  value: string;
  type?: string;
  evidence?: string;
}

interface FoundLine {
  evidence?: string;
  description?: string;
  quantity?: string | null;
  unit?: string | null;
  unitPrice?: string | null;
  amount?: string | null;
  fuelGrade?: string | null;
  productCode?: string | null;
}

interface ReviewTaskRow {
  id: string;
  targetModuleKey: string;
  status: "pending_review" | "approved" | "rejected";
  proposedData: Record<string, unknown>;
  postedTargetType: string | null;
  postedTargetId: string | null;
  reviewNotes: string | null;
  reviewedAt: string | null;
  documentVersion: {
    id: string;
    documentId: string;
    fileName: string;
    mimeType: string;
    sourceChannel: string;
    createdAt: string;
  };
  extractionRun: {
    providerName: string;
    modelName: string;
    isMock: boolean;
    documentType: string;
  };
  corrections: Array<{ id: string; fieldKey: string; originalValue: unknown; correctedValue: unknown; createdAt: string }>;
}

interface FuelLine {
  grade: string;
  gallons: string;
  unitPrice: string;
  amount: string;
}

interface ReceiptLine {
  sku: string;
  cases: string;
}

interface Draft {
  kind: Kind;
  locationId: string;
  locationChosen: boolean;
  values: Record<string, string>;
  others: FoundField[];
  fuelLines: FuelLine[];
  receiptLines: ReceiptLine[];
  notes: string;
  extractedLines?: FoundLine[];
}

type LocationRow = { id: string; code: string; name: string };

function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v);
}

function kindOf(t: ReviewTaskRow): Kind {
  const c = str(t.proposedData.category);
  if (KINDS.some((k) => k.key === c)) return c as Kind;
  if (t.targetModuleKey === "fuel_delivery" || t.targetModuleKey === "fuel_invoice" || t.targetModuleKey === "inventory_receipt") {
    return t.targetModuleKey;
  }
  return "general_document";
}

function fieldsOf(p: Record<string, unknown>): FoundField[] {
  return Array.isArray(p.fields) ? (p.fields as FoundField[]).filter((f) => f && typeof f.key === "string") : [];
}

function linesOf(p: Record<string, unknown>): FoundLine[] {
  return Array.isArray(p.lineItems) ? (p.lineItems as FoundLine[]) : [];
}

/** The value shown for a key: the reviewer's own value first, then the value read from the file. */
function initialValue(p: Record<string, unknown>, key: string): string {
  const direct = p[key];
  if (typeof direct === "string" || typeof direct === "number") return str(direct);
  const f = fieldsOf(p).find((x) => x.key === key);
  if (f) return f.value ?? "";
  if (key === "bolReference") return str(p.deliveryReference);
  if (key === "total") return str(p.amount);
  return "";
}

function toDraft(t: ReviewTaskRow): Draft {
  const p = t.proposedData ?? {};
  const kind = kindOf(t);
  const allKeys = new Set(Object.values(KEY_FIELDS).flatMap((list) => list.map((f) => f.key)));
  const values: Record<string, string> = {};
  for (const key of allKeys) values[key] = initialValue(p, key);
  // Dates read from the file are kept as yyyy-mm-dd for the date pickers.
  for (const key of ["deliveryDate", "invoiceDate", "dueDate", "issueDate", "expiryDate", "documentDate"]) {
    values[key] = (values[key] ?? "").slice(0, 10);
  }
  if (!values.deliveryDate) values.deliveryDate = initialValue(p, "loadDate").slice(0, 10);

  const others = fieldsOf(p).filter((f) => !allKeys.has(f.key) && f.key !== "loadDate");

  let fuelLines: FuelLine[] = [];
  if (Array.isArray(p.fuelLines) && p.fuelLines.length > 0) {
    fuelLines = (p.fuelLines as Array<Record<string, unknown>>).map((l) => ({
      grade: str(l.grade),
      gallons: str(l.gallons),
      unitPrice: str(l.unitPrice ?? l.dayPrice ?? l.price),
      amount: str(l.amount),
    }));
  } else {
    const items = linesOf(p).filter((l) => l.fuelGrade);
    if (items.length > 0) {
      fuelLines = items.map((l) => ({ grade: str(l.fuelGrade), gallons: str(l.quantity), unitPrice: str(l.unitPrice), amount: str(l.amount) }));
    } else if (p.quantityGallons) {
      fuelLines = [{ grade: str(p.fuelGrade) || str(items[0]?.fuelGrade) || "Regular", gallons: str(p.quantityGallons), unitPrice: str(p.quotedUnitPrice), amount: "" }];
    }
  }
  if (fuelLines.length === 0) fuelLines = [{ grade: "Regular", gallons: "", unitPrice: "", amount: "" }];

  let receiptLines: ReceiptLine[] = [];
  if (Array.isArray(p.receiptLines) && p.receiptLines.length > 0) {
    receiptLines = (p.receiptLines as Array<Record<string, unknown>>).map((l) => ({ sku: str(l.sku), cases: str(l.quantityCases ?? l.cases) }));
  } else {
    const items = linesOf(p).filter((l) => l.productCode);
    receiptLines = items.length
      ? items.map((l) => ({ sku: str(l.productCode), cases: str(l.quantity) }))
      : p.sku
        ? [{ sku: str(p.sku), cases: str(p.quantityCases) }]
        : [];
  }
  if (receiptLines.length === 0) receiptLines = [{ sku: "", cases: "" }];

  return {
    kind,
    locationId: str(p.locationId),
    locationChosen: p.locationChosen === true,
    values,
    others,
    fuelLines,
    receiptLines,
    notes: t.reviewNotes ?? "",
  };
}

/** Writes the draft back in the shape the server reads on approval. */
function toProposed(base: Record<string, unknown>, d: Draft): Record<string, unknown> {
  const keys = KEY_FIELDS[d.kind];
  const fields = [...fieldsOf(base)];
  const next: Record<string, unknown> = { ...base };
  for (const f of keys) {
    const value = (d.values[f.key] ?? "").trim();
    next[f.key] = value;
    const at = fields.findIndex((x) => x.key === f.key);
    if (at >= 0) fields[at] = { ...fields[at]!, value };
    else if (value) fields.push({ key: f.key, label: f.label, value, type: f.type, evidence: "Typed in Inbox" });
  }
  for (const o of d.others) {
    const at = fields.findIndex((x) => x.key === o.key);
    if (at >= 0) fields[at] = { ...fields[at]!, value: o.value, label: o.label };
    else fields.push({ ...o, evidence: o.evidence ?? "Typed in Inbox" });
  }
  // Older single-value keys, kept in step so an empty box stays empty after approval.
  next.deliveryReference = (d.values.bolReference ?? "").trim() || (d.values.invoiceNumber ?? "").trim();
  next.amount = (d.values.total ?? "").trim();
  next.dueDate = keys.some((k) => k.key === "dueDate") ? (d.values.dueDate ?? "").trim() : "";
  next.fields = fields;
  if (d.extractedLines) next.lineItems = d.extractedLines;
  next.category = d.kind;
  next.locationId = d.locationId || base.locationId;
  next.locationChosen = d.locationChosen;
  next.fuelLines =
    d.kind === "fuel_delivery" || d.kind === "fuel_invoice"
      ? d.fuelLines
          .filter((l) => l.grade.trim() || l.gallons.trim())
          .map((l) => ({ grade: l.grade.trim(), gallons: l.gallons.trim(), unitPrice: l.unitPrice.trim(), amount: l.amount.trim() }))
      : [];
  next.receiptLines =
    d.kind === "inventory_receipt"
      ? d.receiptLines.filter((l) => l.sku.trim()).map((l) => ({ sku: l.sku.trim(), quantityCases: l.cases.trim() }))
      : [];
  return next;
}

const STATUS: Record<ReviewTaskRow["status"], { label: string; tone: Tone }> = {
  pending_review: { label: "To check", tone: "warn" },
  approved: { label: "Saved", tone: "ok" },
  rejected: { label: "Skipped", tone: "neutral" },
};

function postedMessage(type: string): { text: string; tab: string } {
  switch (type) {
    case "fuel_delivery":
      return { text: "Saved as a fuel delivery. It is checked when the invoice comes.", tab: "fuel" };
    case "supplier_invoice":
      return { text: "Saved as a fuel invoice and checked against the delivery.", tab: "fuel" };
    case "inventory_receipt":
      return { text: "Saved as a stock delivery in Inventory. Confirm it there to add it to stock.", tab: "inventory" };
    case "obligation":
      return { text: "Saved to Bills & Renewals with its dates.", tab: "vault" };
    default:
      return { text: "Saved to Bills & Renewals.", tab: "vault" };
  }
}

export function ReviewCenterView({
  token,
  locations,
  selectedLocationId,
  selectedRecordId,
  onSelectRecord,
  onNavigate,
}: {
  token: string;
  locations: LocationRow[];
  selectedLocationId: string;
  selectedRecordId?: string;
  onSelectRecord?: (id: string) => void;
  onNavigate?: (tab: string) => void;
}) {
  const [tasks, setTasks] = useState<ReviewTaskRow[] | null>(null);
  const [activeId, setActiveId] = useState<string>(selectedRecordId ?? "");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [filter, setFilter] = useState<"pending_review" | "approved" | "rejected" | "">("pending_review");
  const [message, setMessage] = useState<{ text: string; tab?: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newField, setNewField] = useState({ label: "", value: "" });

  const refresh = useCallback(
    async (preferId?: string) => {
      try {
        const qs = filter ? `?status=${filter}` : "";
        const rows = await apiRequest<ReviewTaskRow[]>(`/review/tasks${qs}`, { token });
        setTasks(rows);
        setActiveId((currentId) => {
          const chosen = rows.find((r) => r.id === preferId) ?? rows.find((r) => r.id === currentId) ?? rows[0] ?? null;
          setDraft(chosen ? toDraft(chosen) : null);
          return chosen?.id ?? "";
        });
      } catch (err) {
        setError(errorText(err));
      }
    },
    [token, filter],
  );

  useEffect(() => {
    void refresh(selectedRecordId);
    // Only reload from the server when token or filter changes; picking a row is handled locally below.
  }, [refresh]);

  useEffect(() => {
    if (!selectedRecordId || !tasks) return;
    const hit = tasks.find((r) => r.id === selectedRecordId);
    if (hit && hit.id !== activeId) {
      setActiveId(hit.id);
      setDraft(toDraft(hit));
    }
  }, [selectedRecordId, tasks, activeId]);

  const active = tasks?.find((t) => t.id === activeId) ?? null;
  const editable = active?.status === "pending_review";
  const locById = useMemo(() => new Map(locations.map((l) => [l.id, l])), [locations]);

  function select(t: ReviewTaskRow) {
    setActiveId(t.id);
    setDraft(toDraft(t));
    setMessage(null);
    setError("");
    onSelectRecord?.(t.id);
  }

  function setValue(key: string, value: string) {
    setDraft((d) => (d ? { ...d, values: { ...d.values, [key]: value } } : d));
  }

  async function save(quiet = false): Promise<boolean> {
    if (!active || !draft) return false;
    try {
      await apiRequest(`/review/tasks/${active.id}`, {
        token,
        method: "PATCH",
        body: {
          proposedData: toProposed(active.proposedData, draft),
          targetModuleKey: moduleFor(draft.kind),
          reviewNotes: draft.notes,
        },
      });
      if (!quiet) {
        setMessage({ text: "Changes saved. Nothing is posted until you press Approve." });
        await refresh(active.id);
      }
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  }

  async function approve() {
    if (!active || !draft) return;
    setError("");
    setMessage(null);
    const needsStore = draft.kind !== "fuel_invoice";
    if (needsStore && !draft.locationId) {
      setError("Pick the store this is for.");
      return;
    }
    setBusy(true);
    try {
      if (!(await save(true))) return;
      const sendStore = draft.kind !== "fuel_invoice" || draft.locationChosen;
      const res = await apiRequest<{ postedTargetType: string; postedTargetId: string }>(`/review/tasks/${active.id}/approve`, {
        token,
        method: "POST",
        body: {
          ...(sendStore && draft.locationId ? { locationId: draft.locationId } : {}),
          reviewNotes: draft.notes || "Checked in Inbox",
          finalData: toProposed(active.proposedData, draft),
        },
      });
      const m = postedMessage(res.postedTargetType);
      setMessage(m);
      await refresh();
    } catch (err) {
      setError(errorText(err));
      await refresh(active.id);
    } finally {
      setBusy(false);
    }
  }

  async function skip() {
    if (!active) return;
    setBusy(true);
    setError("");
    setMessage(null);
    try {
      await apiRequest(`/review/tasks/${active.id}/reject`, {
        token,
        method: "POST",
        body: { reviewNotes: draft?.notes && draft.notes.trim().length >= 2 ? draft.notes : "Not needed" },
      });
      setMessage({ text: "Skipped. The file is kept but nothing is saved from it." });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const p = active?.proposedData ?? {};
  const warnings = Array.isArray(p.warnings) ? (p.warnings as unknown[]).map(str).filter(Boolean) : [];
  const [boundaries,setBoundaries] = useState("");
  const [uploadStore,setUploadStore] = useState("");
  const readMethod = str(p.readMethod);
  const sourcePages = Array.isArray(p.sourcePages) ? p.sourcePages.join(", ") : "";
  const ocr = typeof p.ocrConfidence === "number" ? Math.round(p.ocrConfidence as number) : null;
  const otherLines = linesOf(p).filter((l) => !l.fuelGrade && !l.productCode);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Inbox</h1>
          <p className="page-subtitle">
            Upload any receipt, invoice, ticket, bill or license, as a PDF or a photo. BusinessOS reads it and shows what it found next to
            the file. Fix anything that is wrong, then approve to save it.
          </p>
        </div>
      </div>

      {!selectedLocationId && (
        <div className="card" style={{ padding: "1rem 1.25rem" }}>
          <label style={{ maxWidth: 340 }}>
            Receiving store
            <select value={uploadStore} onChange={e=>setUploadStore(e.target.value)}>
              <option value="">Choose a store</option>
              {locations.map(l=><option key={l.id} value={l.id}>{storeLabel(l)}</option>)}
            </select>
          </label>
        </div>
      )}
      <PdfDropSave
        token={token}
        targetHint="auto"
        locationId={selectedLocationId || uploadStore || undefined}
        title="Upload receipts, invoices, bills or photos"
        subtitle="A PDF, a phone photo (iPhone photos too), a scan, or a text or CSV file. Up to 15 MB each, several at once. Photos are read on this server."
        onCompleted={(res) => {
          setFilter("pending_review");
          setActiveId(res.savedTargetId);
          onSelectRecord?.(res.savedTargetId);
          void refresh(res.savedTargetId);
        }}
      />

      {active && editable && (
        <details className="card" style={{ padding: "0.9rem 1.2rem" }}>
          <summary>Correct the document grouping</summary>
          <p className="small muted" style={{ margin: "0.5rem 0 0.65rem" }}>
            Enter the starting page of every document, including 1. This replaces unapproved reviews and their corrections for this file.
          </p>
          <div className="row">
            <input
              aria-label="Document starting pages"
              value={boundaries}
              onChange={e=>setBoundaries(e.target.value)}
              placeholder="1, 4, 7"
              style={{ maxWidth: 240 }}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                const parts = boundaries
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                const starts = parts.map((s) => Number(s));
                const valid =
                  starts.length > 0 &&
                  starts.every((n) => Number.isInteger(n) && n >= 1) &&
                  starts[0] === 1 &&
                  starts.every((n, i) => i === 0 || n > starts[i - 1]!);
                if (!valid) {
                  setError("Enter comma-separated page numbers starting with 1, e.g. 1, 4, 7.");
                  return;
                }
                setError("");
                try {
                  setBusy(true);
                  const res = await apiRequest<{ reviewIds: string[] }>(`/review/tasks/${active.id}/regroup`, {
                    token,
                    method: "POST",
                    body: { starts },
                  });
                  await refresh(res.reviewIds[0]);
                } catch (e) {
                  setError(errorText(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Apply grouping
            </button>
          </div>
        </details>
      )}
      {sourcePages && <p className="hint" style={{ margin: "0 0 0.85rem" }}>Current review covers original page(s) {sourcePages}. Verify the document boundary against the preview.</p>}
      {message && (
        <div role="status" className="alert-banner ok">
          <span style={{ flex: 1 }}>{message.text}</span>
          {message.tab && onNavigate && (
            <button type="button" className="btn-link" onClick={() => onNavigate(message.tab!)}>
              Open
            </button>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="alert-banner error">
          {error}
        </div>
      )}

      <div className="split">
        <div className="card flush">
          <div className="card-header">
            <div className="segmented" style={{ margin: 0 }}>
              {(
                [
                  ["pending_review", "To check"],
                  ["approved", "Saved"],
                  ["rejected", "Skipped"],
                  ["", "All"],
                ] as const
              ).map(([key, label]) => (
                <button key={label} type="button" className={filter === key ? "active" : ""} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {!tasks ? (
            <ListSkeleton rows={6} />
          ) : tasks.length === 0 ? (
            <Empty title={filter === "pending_review" ? "Nothing to check" : "Nothing here"}>
              {filter === "pending_review" && <span>Upload a file above and it shows up here.</span>}
            </Empty>
          ) : (
            <ul className="inbox-list">
              {tasks.map((t) => {
                const loc = locById.get(str(t.proposedData.locationId));
                return (
                  <li key={t.id} className={`inbox-item ${t.id === activeId ? "active" : ""}`} onClick={() => select(t)}>
                    <div className="row between" style={{ flexWrap: "nowrap" }}>
                      <span className="inbox-item-name">{t.documentVersion.fileName}</span>
                      {filter === "" && <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>}
                    </div>
                    <div className="inbox-item-meta">
                      {KIND_LABEL[kindOf(t)] ?? "Document"}
                      {loc ? `, ${loc.code}` : ""}
                    </div>
                    <div className="inbox-item-meta">{dateTime(t.documentVersion.createdAt)}</div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {active && draft ? (
          <div className="card">
            <div className="row between" style={{ marginBottom: "1rem", alignItems: "flex-start" }}>
              <div style={{ minWidth: 0 }}>
                <h2 className="card-title" style={{ margin: 0, overflowWrap: "anywhere" }}>
                  {active.documentVersion.fileName}
                </h2>
                <p className="card-sub">
                  {READ_METHOD[readMethod] ?? "Uploaded"}
                  {ocr !== null && readMethod.endsWith("ocr") ? `. OCR confidence ${ocr}%.` : "."}
                  {readMethod !== "openai" && active.extractionRun.providerName !== "local-reader" && !active.extractionRun.isMock
                    ? ` Some values were suggested by ${active.extractionRun.providerName}.`
                    : ""}
                </p>
              </div>
              <Badge tone={STATUS[active.status].tone}>{STATUS[active.status].label}</Badge>
            </div>

            <div className="review-layout">
              <div>
                <SourcePreviewPanel token={token} documentId={active.documentVersion.documentId} page={Number((p.sourcePages as number[] | undefined)?.[0] ?? 1)} />
                {readMethod === "openai" && (
                  <details>
                    <summary>Check OpenAI suggestions by page</summary>
                    <ul>
                      {[...fieldsOf(p), ...linesOf(p)].map((item, index) => (
                        item.evidence && <li key={index}>{item.evidence}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>

              <div className="stack" style={{ alignContent: "start" }}>
                {warnings.length > 0 && (
                  <div className="alert-banner warn" style={{ margin: 0 }}>
                    <AlertTriangle />
                    <div>
                      {warnings.map((w, i) => (
                        <div key={i}>{w}</div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="form-grid two-col">
                  <label>
                    What is this?
                    <select
                      disabled={!editable}
                      value={draft.kind}
                      onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })}
                    >
                      {KINDS.map((k) => (
                        <option key={k.key} value={k.key}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Store
                    <select
                      disabled={!editable}
                      value={draft.kind === "fuel_invoice" && !draft.locationChosen ? "" : draft.locationId}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          locationId: e.target.value || draft.locationId,
                          locationChosen: Boolean(e.target.value),
                        })
                      }
                    >
                      {draft.kind === "fuel_invoice" ? (
                        <option value="">Find it from the delivery</option>
                      ) : (
                        !draft.locationId && <option value="">Pick a store</option>
                      )}
                      {locations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {storeLabel(l)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div>
                  <p className="section-label">Details</p>
                  <div className="form-grid two-col">
                    {KEY_FIELDS[draft.kind].map((f) => (
                      <label key={f.key}>
                        {f.label}
                        <input
                          type={f.type === "date" ? "date" : "text"}
                          inputMode={f.type === "money" ? "decimal" : undefined}
                          disabled={!editable}
                          value={draft.values[f.key] ?? ""}
                          onChange={(e) => setValue(f.key, e.target.value)}
                        />
                      </label>
                    ))}
                  </div>
                </div>

                {(draft.kind === "fuel_delivery" || draft.kind === "fuel_invoice") && (
                  <FuelLinesEditor
                    kind={draft.kind}
                    lines={draft.fuelLines}
                    disabled={!editable}
                    onChange={(fuelLines) => setDraft({ ...draft, fuelLines })}
                  />
                )}

                {draft.kind === "inventory_receipt" && (
                  <div>
                    <p className="section-label">Products received</p>
                    <div className="line-editor">
                      {draft.receiptLines.map((l, i) => (
                        <div key={i} className="line-editor-row two">
                          <label>
                            SKU or UPC
                            <input
                              disabled={!editable}
                              value={l.sku}
                              onChange={(e) =>
                                setDraft({ ...draft, receiptLines: draft.receiptLines.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)) })
                              }
                            />
                          </label>
                          <label>
                            Cases
                            <input
                              disabled={!editable}
                              inputMode="decimal"
                              value={l.cases}
                              onChange={(e) =>
                                setDraft({ ...draft, receiptLines: draft.receiptLines.map((x, j) => (j === i ? { ...x, cases: e.target.value } : x)) })
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label="Remove product"
                            disabled={!editable || draft.receiptLines.length === 1}
                            onClick={() => setDraft({ ...draft, receiptLines: draft.receiptLines.filter((_, j) => j !== i) })}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      ))}
                    </div>
                    {editable && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ marginTop: "0.5rem" }}
                        onClick={() => setDraft({ ...draft, receiptLines: [...draft.receiptLines, { sku: "", cases: "" }] })}
                      >
                        <Plus />
                        Add a product
                      </button>
                    )}
                  </div>
                )}

                <div>
                  <p className="section-label">Other values read from the file</p>
                  {draft.others.length === 0 ? (
                    <p className="small muted" style={{ margin: "0 0 0.5rem" }}>
                      None. Add one below if the file shows something you want to keep.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="field-table">
                        <tbody>
                          {draft.others.map((o, i) => (
                            <tr key={`${o.key}-${i}`}>
                              <td style={{ width: "38%" }}>
                                <div style={{ fontWeight: 550 }}>{o.label}</div>
                                {o.evidence && (
                                  <div className="evidence" title={o.evidence}>
                                    {o.evidence}
                                  </div>
                                )}
                              </td>
                              <td>
                                <input
                                  disabled={!editable}
                                  value={o.value}
                                  onChange={(e) =>
                                    setDraft({ ...draft, others: draft.others.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })
                                  }
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {editable && (
                    <div className="line-editor-row two" style={{ marginTop: "0.5rem" }}>
                      <input placeholder="Name, e.g. Truck number" value={newField.label} onChange={(e) => setNewField({ ...newField, label: e.target.value })} />
                      <input placeholder="Value" value={newField.value} onChange={(e) => setNewField({ ...newField, value: e.target.value })} />
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Add value"
                        disabled={!newField.label.trim() || !newField.value.trim()}
                        onClick={() => {
                          const slug = newField.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "value";
                          setDraft({
                            ...draft,
                            others: [...draft.others, { key: `custom_${slug}`, label: newField.label.trim(), value: newField.value.trim(), type: "text" }],
                          });
                          setNewField({ label: "", value: "" });
                        }}
                      >
                        <Plus />
                      </button>
                    </div>
                  )}
                </div>

                {otherLines.length > 0 && (
                  <details>
                    <summary>Lines read from the file ({otherLines.length})</summary>
                    <div className="table-wrap" style={{ marginTop: "0.5rem" }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Line</th>
                            <th className="num">Qty</th>
                            <th className="num">Price</th>
                            <th className="num">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {otherLines.map((l, i) => (
                            <tr key={i}>
                              <td>{l.description}</td>
                              <td className="num">{l.quantity}</td>
                              <td className="num">{l.unitPrice}</td>
                              <td className="num">{l.amount}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}

                {str(p.textPreview) && (
                  <details>
                    <summary>All text read from the file</summary>
                    <pre className="text-preview" style={{ marginTop: "0.5rem" }}>
                      {str(p.textPreview)}
                    </pre>
                  </details>
                )}

                <label>
                  Note
                  <input
                    disabled={!editable}
                    value={draft.notes}
                    onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                    placeholder="Optional"
                  />
                </label>

                <InvoiceLinesEditor key={active.id} value={linesOf(p)} disabled={!editable} onChange={items => setDraft({ ...draft, extractedLines: items })} />
                {editable ? (
                  <div className="row">
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void approve()}>
                      {busy ? "Saving..." : "Approve and save"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        void save().finally(() => setBusy(false));
                      }}
                    >
                      Save changes
                    </button>
                    <span className="spacer" />
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void skip()}>
                      Skip
                    </button>
                  </div>
                ) : (
                  <div className="inline-edit-box" style={{ marginTop: 0 }}>
                    <strong>{active.status === "approved" ? postedMessage(active.postedTargetType ?? "").text : "Skipped. Nothing was saved from this file."}</strong>
                    {active.status === "approved" && onNavigate && (
                      <div style={{ marginTop: "0.35rem" }}>
                        <button type="button" className="btn-link" onClick={() => onNavigate(postedMessage(active.postedTargetType ?? "").tab)}>
                          Open it
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {active.corrections.length > 0 && (
                  <details>
                    <summary>Changes made here ({active.corrections.length})</summary>
                    <ul className="small" style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem", color: "var(--text-secondary)" }}>
                      {active.corrections.slice(0, 30).map((c) => (
                        <li key={c.id}>
                          {c.fieldKey} changed on {dateTime(c.createdAt)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          </div>
        ) : !tasks ? (
          <div className="card">
            <TableSkeleton columns={3} rows={6} />
          </div>
        ) : (
          tasks &&
          tasks.length > 0 && (
            <div className="card">
              <Empty title="Pick a file on the left" />
            </div>
          )
        )}
      </div>
    </div>
  );
}

function FuelLinesEditor({
  kind,
  lines,
  disabled,
  onChange,
}: {
  kind: "fuel_delivery" | "fuel_invoice";
  lines: FuelLine[];
  disabled: boolean;
  onChange: (lines: FuelLine[]) => void;
}) {
  const set = (i: number, patch: Partial<FuelLine>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const invoice = kind === "fuel_invoice";
  return (
    <div>
      <p className="section-label">{invoice ? "Fuel billed" : "Fuel delivered"}</p>
      <div className="line-editor">
        {lines.map((l, i) => (
          <div key={i} className={`line-editor-row ${invoice ? "" : "three"}`}>
            <label>
              Grade
              <input disabled={disabled} value={l.grade} onChange={(e) => set(i, { grade: e.target.value })} list="inbox-grades" />
            </label>
            <label>
              Gallons
              <input disabled={disabled} inputMode="decimal" value={l.gallons} onChange={(e) => set(i, { gallons: e.target.value })} />
            </label>
            <label>
              {invoice ? "Price per gallon" : "Price that day"}
              <input disabled={disabled} inputMode="decimal" value={l.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} />
            </label>
            {invoice && (
              <label>
                Amount
                <input disabled={disabled} inputMode="decimal" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} />
              </label>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="Remove line"
              disabled={disabled || lines.length === 1}
              onClick={() => onChange(lines.filter((_, j) => j !== i))}
            >
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
      <datalist id="inbox-grades">
        {["Regular", "Midgrade", "Premium", "Diesel", "E85", "Kerosene"].map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      {!disabled && (
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          style={{ marginTop: "0.5rem" }}
          onClick={() => onChange([...lines, { grade: "", gallons: "", unitPrice: "", amount: "" }])}
        >
          <Plus />
          Add another fuel
        </button>
      )}
    </div>
  );
}
