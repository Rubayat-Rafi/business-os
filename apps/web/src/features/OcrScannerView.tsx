import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  ScanText,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { apiDownload, apiRequest, errorText } from "../api.ts";
import { SegmentedMeterBar } from "../components/Charts.tsx";
import { fileToBase64, inferMimeType, UPLOAD_ACCEPT } from "../components/PdfDropSave.tsx";
import { SourcePreviewPanel } from "../components/SourcePreviewPanel.tsx";
import { Badge, Empty, Sheet, TableSkeleton, dateTime, money, shortDate, storeLabel, type Tone } from "../components/ui.tsx";

type LocationRow = { id: string; code: string; name: string };
type DocKind =
  | "inventory_receipt"
  | "fuel_delivery"
  | "fuel_invoice"
  | "utility_bill"
  | "license"
  | "insurance_permit"
  | "general_document";
type SaveDestination = "ocr_records" | "vault" | "fuel_delivery" | "fuel_invoice" | "inventory_receipt";
type ScanMode = "hybrid" | "rapidocr" | "openai";

interface ReaderInfo {
  openAIConfigured: boolean;
  model: string;
  pythonOcrAvailable: boolean;
}

interface OcrField {
  key: string;
  label: string;
  value: string;
  type: "text" | "number" | "money" | "date" | "gallons";
  evidence?: string;
}

interface OcrLineItem {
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

interface OcrDetectedTable {
  page: number;
  title: string;
  headers: string[];
  rows: string[][];
}

interface OcrPageReading {
  page: number;
  method: string;
  confidence: number | null;
  text: string;
}

interface OcrRecordRow {
  id: string;
  locationId: string | null;
  documentId: string | null;
  documentVersionId: string | null;
  fileName: string;
  mimeType: string;
  status: "pending_review" | "approved" | "rejected";
  documentKind: DocKind;
  saveDestination: SaveDestination | null;
  postedTargetType: string | null;
  postedTargetId: string | null;
  readMethod: string;
  ocrConfidence: number | null;
  pageCount: number;
  vendor: string | null;
  referenceNumber: string | null;
  documentDate: string | null;
  dueDate: string | null;
  subtotal: string | null;
  tax: string | null;
  total: string | null;
  extractedFields: OcrField[];
  lineItems: OcrLineItem[];
  detectedTables: OcrDetectedTable[];
  pageReadings?: OcrPageReading[];
  rawText?: string;
  warnings: string[];
  notes: string | null;
  wasEdited: boolean;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  location: { id: string; code: string; name: string } | null;
  suggestedDestination?: SaveDestination | null;
  suggestedLocationId?: string | null;
}

interface EditDraft {
  locationId: string;
  documentKind: DocKind;
  vendor: string;
  referenceNumber: string;
  documentDate: string;
  dueDate: string;
  subtotal: string;
  tax: string;
  total: string;
  notes: string;
  extractedFields: OcrField[];
  lineItems: OcrLineItem[];
  detectedTables: OcrDetectedTable[];
}

interface ActiveScanJob {
  jobId: string;
  fileName: string;
  mode: ScanMode;
  status: "queued" | "extracting" | "needs_review" | "failed";
  startedAt: number;
  elapsedSec: number;
  recordId?: string;
  error?: string;
  autoOpen?: boolean;
}

const DOC_KINDS: Array<{ key: DocKind; label: string }> = [
  { key: "inventory_receipt", label: "Stock / Merchandise Invoice" },
  { key: "fuel_delivery", label: "Fuel Delivery / BOL" },
  { key: "fuel_invoice", label: "Fuel Invoice" },
  { key: "utility_bill", label: "Utility Bill" },
  { key: "license", label: "License / Permit" },
  { key: "insurance_permit", label: "Insurance Policy" },
  { key: "general_document", label: "General Receipt / Document" },
];

const DESTINATIONS: Array<{
  key: SaveDestination;
  title: string;
  desc: string;
  tab: string;
  tabLabel: string;
  needsStore: boolean;
}> = [
  {
    key: "ocr_records",
    title: "OCR Books Only",
    desc: "Keep all extracted columns, line items, and scan tables posted inside Receipts & OCR.",
    tab: "ocr",
    tabLabel: "Receipts & OCR",
    needsStore: false,
  },
  {
    key: "vault",
    title: "Bills & Renewals",
    desc: "Save in Receipts & OCR and file under Bills & Renewals with optional due-date reminder.",
    tab: "vault",
    tabLabel: "Bills & Renewals",
    needsStore: true,
  },
  {
    key: "fuel_delivery",
    title: "Fuel Delivery Ticket",
    desc: "Save in Receipts & OCR and log fuel gallons by grade into Fuel Audit.",
    tab: "fuel",
    tabLabel: "Fuel Audit",
    needsStore: true,
  },
  {
    key: "fuel_invoice",
    title: "Fuel Invoice",
    desc: "Save in Receipts & OCR and post billed fuel charges and taxes into Fuel Audit.",
    tab: "fuel",
    tabLabel: "Fuel Audit",
    needsStore: true,
  },
  {
    key: "inventory_receipt",
    title: "Inventory Receipt",
    desc: "Save in Receipts & OCR and create a draft stock receipt in Inventory & Stock.",
    tab: "inventory",
    tabLabel: "Inventory & Stock",
    needsStore: true,
  },
];

const STATUS_BADGE: Record<string, { label: string; tone: Tone }> = {
  pending_review: { label: "For review", tone: "warn" },
  approved: { label: "Posted", tone: "ok" },
  rejected: { label: "Excluded", tone: "neutral" },
};

const DEST_LABEL: Record<string, string> = Object.fromEntries(DESTINATIONS.map((d) => [d.key, d.title]));
const KIND_LABEL: Record<string, string> = Object.fromEntries(DOC_KINDS.map((k) => [k.key, k.label]));

const ALL_LINE_COLUMNS: Array<{ key: keyof Omit<OcrLineItem, "page" | "evidence">; label: string; always?: boolean; num?: boolean }> = [
  { key: "code", label: "Item / SKU" },
  { key: "upc", label: "UPC" },
  { key: "description", label: "Description", always: true },
  { key: "quantity", label: "Qty", always: true, num: true },
  { key: "unit", label: "Unit" },
  { key: "size", label: "Size" },
  { key: "casePackSize", label: "Pack", num: true },
  { key: "unitPrice", label: "Rate", always: true, num: true },
  { key: "discount", label: "Discount", num: true },
  { key: "amount", label: "Amount", always: true, num: true },
  { key: "bottleCost", label: "Bottle Cost", num: true },
  { key: "fuelGrade", label: "Fuel Grade" },
];

function defaultDestinationForKind(kind: DocKind): SaveDestination {
  if (kind === "fuel_delivery") return "fuel_delivery";
  if (kind === "fuel_invoice") return "fuel_invoice";
  if (kind === "utility_bill" || kind === "license" || kind === "insurance_permit") return "vault";
  return "ocr_records";
}

function toDraft(r: OcrRecordRow): EditDraft {
  return {
    locationId: r.locationId ?? "",
    documentKind: r.documentKind,
    vendor: r.vendor ?? "",
    referenceNumber: r.referenceNumber ?? "",
    documentDate: (r.documentDate ?? "").slice(0, 10),
    dueDate: (r.dueDate ?? "").slice(0, 10),
    subtotal: r.subtotal ?? "",
    tax: r.tax ?? "",
    total: r.total ?? "",
    notes: r.notes ?? "",
    extractedFields: Array.isArray(r.extractedFields) ? r.extractedFields : [],
    lineItems: Array.isArray(r.lineItems) ? r.lineItems : [],
    detectedTables: Array.isArray(r.detectedTables) ? r.detectedTables : [],
  };
}

function blankLineItem(): OcrLineItem {
  return {
    code: "",
    upc: "",
    description: "",
    quantity: "",
    unit: "",
    size: "",
    casePackSize: "",
    unitPrice: "",
    discount: "",
    amount: "",
    bottleCost: "",
    fuelGrade: "",
    page: 1,
    evidence: "Added manually",
  };
}

function readMethodLabel(method: string): string {
  if (method === "openai") return "ChatGPT Vision AI";
  if (method === "pdf_ocr") return "Smart Tables OCR";
  if (method === "image_ocr") return "Fast Receipt OCR";
  if (method === "pdf_text") return "PDF Text";
  return method || "OCR";
}

export function OcrScannerView({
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
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);

  const [records, setRecords] = useState<OcrRecordRow[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [search, setSearch] = useState("");
  const [uploadStoreId, setUploadStoreId] = useState(selectedLocationId || "");
  const [scanMode, setScanMode] = useState<ScanMode>("hybrid");
  const [readerInfo, setReaderInfo] = useState<ReaderInfo | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [activeScans, setActiveScans] = useState<ActiveScanJob[]>([]);
  const activeScansRef = useRef<ActiveScanJob[]>([]);
  activeScansRef.current = activeScans;
  const [banner, setBanner] = useState<{ text: string; tab?: string; tabLabel?: string } | null>(null);
  const [error, setError] = useState("");

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [activeRecord, setActiveRecord] = useState<OcrRecordRow | null>(null);
  const activeRecordRef = useRef<OcrRecordRow | null>(null);
  activeRecordRef.current = activeRecord;
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  editingRef.current = editing;
  const lastAutoOpenedRef = useRef("");
  const [showPreview, setShowPreview] = useState(true);
  const [showAllCols, setShowAllCols] = useState(false);
  const [detailTab, setDetailTab] = useState<"lines" | "tables" | "fields" | "raw">("lines");
  const [newField, setNewField] = useState({ label: "", value: "" });
  const [saving, setSaving] = useState(false);

  const [showDestSheet, setShowDestSheet] = useState(false);
  const [destChoice, setDestChoice] = useState<SaveDestination>("ocr_records");
  const [destLocationId, setDestLocationId] = useState("");
  const [createObligation, setCreateObligation] = useState(true);
  const [autoCreateProducts, setAutoCreateProducts] = useState(true);
  const [destError, setDestError] = useState("");

  useEffect(() => {
    if (selectedLocationId) setUploadStoreId(selectedLocationId);
  }, [selectedLocationId]);

  const loadList = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (selectedLocationId) qs.set("locationId", selectedLocationId);
      if (statusFilter) qs.set("status", statusFilter);
      if (search.trim()) qs.set("search", search.trim());
      const rows = await apiRequest<OcrRecordRow[]>(`/ocr-records${qs.toString() ? `?${qs.toString()}` : ""}`, { token });
      setRecords(rows);
      setSelectedIds((prev) => prev.filter((id) => rows.some((r) => r.id === id && r.status === "pending_review")));
    } catch (err) {
      setError(errorText(err));
    }
  }, [token, selectedLocationId, statusFilter, search]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    apiRequest<ReaderInfo>("/ocr-records/reader", { token })
      .then(setReaderInfo)
      .catch(() => setReaderInfo(null));
  }, [token]);

  const openRecord = useCallback(
    async (id: string) => {
      try {
        setError("");
        const full = await apiRequest<OcrRecordRow>(`/ocr-records/${id}`, { token });
        setActiveRecord(full);
        setDraft(toDraft(full));
        setEditing(false);
        setShowAllCols(false);
        setDetailTab(
          Array.isArray(full.lineItems) && full.lineItems.length > 0
            ? "lines"
            : Array.isArray(full.detectedTables) && full.detectedTables.length > 0
              ? "tables"
              : "fields",
        );
        onSelectRecord?.(full.id);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [token, onSelectRecord],
  );

  useEffect(() => {
    if (!selectedRecordId) {
      if (lastAutoOpenedRef.current) {
        lastAutoOpenedRef.current = "";
        setActiveRecord(null);
        setDraft(null);
        setEditing(false);
      }
      return;
    }
    if (lastAutoOpenedRef.current === selectedRecordId) return;
    if (!activeRecord || activeRecord.id !== selectedRecordId) {
      lastAutoOpenedRef.current = selectedRecordId;
      void openRecord(selectedRecordId);
    }
  }, [selectedRecordId, activeRecord, openRecord]);

  const hasPendingJobs = useMemo(
    () => activeScans.some((j) => j.status === "queued" || j.status === "extracting"),
    [activeScans],
  );

  useEffect(() => {
    if (!hasPendingJobs) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const pending = activeScansRef.current.filter((j) => j.status === "queued" || j.status === "extracting");
      if (pending.length === 0) return;
      let shouldReload = false;
      let openAfterId = "";
      const updates = new Map<string, Partial<ActiveScanJob>>();

      await Promise.all(
        pending.map(async (job) => {
          try {
            const res = await apiRequest<{ status: string; fileName?: string; result?: { recordId?: string }; error?: string }>(
              `/ocr-records/jobs/${job.jobId}`,
              { token },
            );
            const elapsedSec = Math.max(1, Math.round((Date.now() - job.startedAt) / 1000));
            if (res.status === "needs_review" && res.result?.recordId) {
              shouldReload = true;
              if (job.autoOpen) openAfterId = res.result.recordId;
              updates.set(job.jobId, { status: "needs_review", recordId: res.result.recordId, elapsedSec });
            } else if (res.status === "failed") {
              updates.set(job.jobId, { status: "failed", error: res.error || "Scan failed", elapsedSec });
            } else {
              updates.set(job.jobId, {
                status: res.status === "extracting" ? "extracting" : "queued",
                elapsedSec,
              });
            }
          } catch (err) {
            updates.set(job.jobId, {
              status: "failed",
              error: errorText(err),
              elapsedSec: Math.max(1, Math.round((Date.now() - job.startedAt) / 1000)),
            });
          }
        }),
      );

      if (cancelled) return;
      if (updates.size > 0) {
        setActiveScans((prev) => prev.map((j) => (updates.has(j.jobId) ? { ...j, ...updates.get(j.jobId) } : j)));
      }
      if (shouldReload) {
        await loadList();
        if (openAfterId && !activeRecordRef.current && !editingRef.current) {
          await openRecord(openAfterId);
        }
      }
    }, 1200);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasPendingJobs, token, loadList, openRecord]);

  async function scanFiles(list: FileList | File[]) {
    const files = Array.from(list);
    if (files.length === 0 || uploading) return;
    setError("");
    setBanner(null);
    setUploading(true);

    try {
      const singleUpload = files.length === 1 && !activeRecord;
      for (const file of files) {
        if (file.size === 0 || file.size > 15 * 1024 * 1024) {
          throw new Error(`"${file.name}" must be between 1 byte and 15 MB.`);
        }
        const contentBase64 = await fileToBase64(file);
        const queued = await apiRequest<{ jobId: string; fileName?: string }>("/ocr-records/scan", {
          token,
          method: "POST",
          body: {
            fileName: file.name || "scan.pdf",
            mimeType: inferMimeType(file),
            contentBase64,
            locationId: selectedLocationId || uploadStoreId || null,
            scanMode,
          },
        });

        setActiveScans((prev) => [
          {
            jobId: queued.jobId,
            fileName: queued.fileName || file.name || "scan.pdf",
            mode: scanMode,
            status: "queued",
            startedAt: Date.now(),
            elapsedSec: 0,
            autoOpen: singleUpload,
          },
          ...prev,
        ]);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(false);
    }
  }

  function buildPayload(d: EditDraft) {
    return {
      locationId: d.locationId || null,
      documentKind: d.documentKind,
      vendor: d.vendor.trim() || null,
      referenceNumber: d.referenceNumber.trim() || null,
      documentDate: d.documentDate.trim() || null,
      dueDate: d.dueDate.trim() || null,
      subtotal: d.subtotal.trim() || null,
      tax: d.tax.trim() || null,
      total: d.total.trim() || null,
      notes: d.notes.trim() || null,
      extractedFields: d.extractedFields,
      lineItems: d.lineItems,
      detectedTables: d.detectedTables,
    };
  }

  async function saveEditsOnly() {
    if (!activeRecord || !draft) return;
    setSaving(true);
    setError("");
    try {
      const updated = await apiRequest<OcrRecordRow>(`/ocr-records/${activeRecord.id}`, {
        token,
        method: "PATCH",
        body: buildPayload(draft),
      });
      setActiveRecord((prev) => ({
        ...updated,
        suggestedDestination: prev?.suggestedDestination ?? null,
        suggestedLocationId: prev?.suggestedLocationId ?? null,
      }));
      setDraft(toDraft(updated));
      setEditing(false);
      setBanner({ text: `Saved changes to "${updated.fileName}".` });
      await loadList();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  function openSavePrompt(preselectDest?: SaveDestination, preselectStoreId?: string | null) {
    if (!activeRecord || !draft) return;
    const pickedDest =
      preselectDest ?? activeRecord.saveDestination ?? activeRecord.suggestedDestination ?? defaultDestinationForKind(draft.documentKind);
    const pickedStore = preselectStoreId || draft.locationId || activeRecord.suggestedLocationId || selectedLocationId || uploadStoreId || "";
    setDestChoice(pickedDest);
    setDestLocationId(pickedStore);
    setCreateObligation(Boolean(draft.dueDate || draft.documentKind === "utility_bill" || draft.documentKind === "license"));
    setAutoCreateProducts(true);
    setDestError("");
    setShowDestSheet(true);
  }

  async function executeApprove(
    destination: SaveDestination,
    locationId: string,
    options?: { createObligation?: boolean; autoCreateProducts?: boolean; goNext?: boolean; viaSheet?: boolean },
  ) {
    if (!activeRecord || !draft) return;
    const chosenMeta = DESTINATIONS.find((d) => d.key === destination)!;
    if (chosenMeta.needsStore && !locationId) {
      if (!options?.viaSheet) {
        openSavePrompt(destination, locationId);
        return;
      }
      setDestError(`Pick a store before posting to ${chosenMeta.title}.`);
      return;
    }

    setSaving(true);
    setDestError("");
    setError("");
    try {
      await apiRequest(`/ocr-records/${activeRecord.id}/approve`, {
        token,
        method: "POST",
        body: {
          destination,
          locationId: locationId || null,
          createObligation: options?.createObligation ?? false,
          autoCreateProducts: options?.autoCreateProducts ?? true,
          finalData: buildPayload(draft),
        },
      });
      setShowDestSheet(false);
      const savedName = activeRecord.fileName;
      const nextPending = (records ?? []).find((r) => r.status === "pending_review" && r.id !== activeRecord.id);
      await loadList();

      if (options?.goNext && nextPending) {
        setBanner({
          text: `Posted "${savedName}" to ${chosenMeta.title}.`,
          tab: chosenMeta.tab !== "ocr" ? chosenMeta.tab : undefined,
          tabLabel: chosenMeta.tabLabel,
        });
        await openRecord(nextPending.id);
        return;
      }

      setActiveRecord(null);
      setDraft(null);
      setEditing(false);
      onSelectRecord?.("");
      setBanner({
        text: `Approved & posted "${savedName}" to ${chosenMeta.title}.`,
        tab: chosenMeta.tab !== "ocr" ? chosenMeta.tab : undefined,
        tabLabel: chosenMeta.tabLabel,
      });
    } catch (err) {
      if (options?.viaSheet) {
        setDestError(errorText(err));
      } else {
        setError(errorText(err));
      }
    } finally {
      setSaving(false);
    }
  }

  async function rejectRecord() {
    if (!activeRecord || !draft) return;
    setSaving(true);
    setError("");
    try {
      await apiRequest(`/ocr-records/${activeRecord.id}/reject`, {
        token,
        method: "POST",
        body: { notes: draft.notes || "Excluded" },
      });
      const fileName = activeRecord.fileName;
      setActiveRecord(null);
      setDraft(null);
      setEditing(false);
      onSelectRecord?.("");
      await loadList();
      setBanner({ text: `Excluded "${fileName}" from books.` });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function deleteRecordById(id: string, fileName: string) {
    setDeletingId(id);
    setError("");
    try {
      await apiRequest(`/ocr-records/${id}`, { token, method: "DELETE" });
      if (activeRecord?.id === id) {
        setActiveRecord(null);
        setDraft(null);
        setEditing(false);
        onSelectRecord?.("");
      }
      setConfirmDeleteId(null);
      await loadList();
      setBanner({ text: `Deleted "${fileName}".` });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setDeletingId(null);
    }
  }

  async function bulkApproveSelected() {
    if (selectedIds.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    setError("");
    try {
      const res = await apiRequest<{ approvedCount: number }>("/ocr-records/bulk-approve", {
        token,
        method: "POST",
        body: {
          ids: selectedIds,
          destination: "ocr_records",
          locationId: selectedLocationId || uploadStoreId || null,
        },
      });
      setSelectedIds([]);
      await loadList();
      setBanner({ text: `Posted ${res.approvedCount} receipt${res.approvedCount === 1 ? "" : "s"} to OCR Books.` });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBulkBusy(false);
    }
  }

  async function downloadCsv() {
    try {
      const qs = new URLSearchParams();
      if (selectedLocationId) qs.set("locationId", selectedLocationId);
      await apiDownload(`/ocr-records/export${qs.toString() ? `?${qs.toString()}` : ""}`, token, "ocr-records-export.csv");
    } catch (err) {
      setError(errorText(err));
    }
  }

  const lineAmountSum = useMemo(() => {
    if (!draft) return 0;
    return draft.lineItems.reduce((sum, item) => {
      const val = Number((item.amount || "").replace(/[$,\s]/g, ""));
      return Number.isFinite(val) ? sum + val : sum;
    }, 0);
  }, [draft]);

  const kpis = useMemo(() => {
    const rows = records ?? [];
    const pending = rows.filter((r) => r.status === "pending_review");
    const approved = rows.filter((r) => r.status === "approved");
    const rejected = rows.filter((r) => r.status === "rejected");
    const pendingSum = pending.reduce((sum, r) => {
      const n = Number(r.total ?? 0);
      return Number.isFinite(n) ? sum + n : sum;
    }, 0);
    const approvedSum = approved.reduce((sum, r) => {
      const n = Number(r.total ?? 0);
      return Number.isFinite(n) ? sum + n : sum;
    }, 0);
    return {
      total: rows.length,
      pendingCount: pending.length,
      approvedCount: approved.length,
      rejectedCount: rejected.length,
      pendingSum,
      approvedSum,
    };
  }, [records]);

  const pendingInView = useMemo(() => (records ?? []).filter((r) => r.status === "pending_review"), [records]);

  // ==================== QUICKBOOKS BILL / RECEIPT VOUCHER VIEW ====================
  if (activeRecord && draft) {
    const canEdit = editing;
    const statusInfo = STATUS_BADGE[activeRecord.status] ?? { label: activeRecord.status, tone: "neutral" as Tone };
    const suggestedDest = activeRecord.suggestedDestination ?? null;
    const suggestedStore = draft.locationId || activeRecord.suggestedLocationId || selectedLocationId || uploadStoreId || "";
    const hasAnotherPending = (records ?? []).some((r) => r.status === "pending_review" && r.id !== activeRecord.id);

    const visibleColumns = ALL_LINE_COLUMNS.filter((col) => {
      if (showAllCols || col.always) return true;
      return draft.lineItems.some((row) => Boolean((row[col.key] ?? "").trim()));
    });

    const parsedTotal = Number((draft.total || "").replace(/[$,\s]/g, ""));
    const displayGrandTotal = draft.total ? money(draft.total) : lineAmountSum > 0 ? money(lineAmountSum) : "$0.00";
    const hasTotalDiff =
      draft.lineItems.length > 0 && Number.isFinite(parsedTotal) && parsedTotal > 0 && Math.abs(parsedTotal - lineAmountSum) > 0.05;

    const currentStoreName = locations.find((l) => l.id === draft.locationId);

    return (
      <div className="ocr-workspace--expanded stack" style={{ gap: "1rem" }}>
        <div className="ocr-action-bar">
          <div style={{ display: "grid", gap: "0.3rem" }}>
            <div className="row" style={{ gap: "0.5rem" }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setActiveRecord(null);
                  setDraft(null);
                  setEditing(false);
                  onSelectRecord?.("");
                }}
              >
                <ArrowLeft />
                Back to Receipts
              </button>
              <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
              {activeRecord.saveDestination && (
                <Badge tone="info">Posted: {DEST_LABEL[activeRecord.saveDestination] ?? activeRecord.saveDestination}</Badge>
              )}
              {activeRecord.status === "pending_review" && suggestedDest && (
                <Badge tone="ok">Vendor match: {DEST_LABEL[suggestedDest] ?? suggestedDest}</Badge>
              )}
            </div>
            <div className="small muted">
              {activeRecord.fileName} · {readMethodLabel(activeRecord.readMethod)} · {activeRecord.pageCount} pg
              {activeRecord.ocrConfidence !== null ? ` · ${activeRecord.ocrConfidence}% confidence` : ""}
              {activeRecord.wasEdited ? " · Edited" : ""}
            </div>
          </div>

          <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowPreview((v) => !v)}>
              {showPreview ? <EyeOff /> : <Eye />}
              {showPreview ? "Hide Receipt" : "Show Receipt"}
            </button>

            {canEdit ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={saving}
                  onClick={() => {
                    setDraft(toDraft(activeRecord));
                    setEditing(false);
                  }}
                >
                  Cancel edit
                </button>
                <button type="button" className="btn btn-sm" disabled={saving} onClick={() => void saveEditsOnly()}>
                  Save changes
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
                <Pencil />
                Edit details
              </button>
            )}

            {suggestedDest && activeRecord.status === "pending_review" && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving}
                onClick={() => void executeApprove(suggestedDest, suggestedStore)}
              >
                <Check />
                Post to {DEST_LABEL[suggestedDest] ?? suggestedDest}
              </button>
            )}

            <button
              type="button"
              className={suggestedDest && activeRecord.status === "pending_review" ? "btn" : "btn btn-primary"}
              disabled={saving}
              onClick={() => openSavePrompt()}
            >
              <CheckCircle2 />
              {suggestedDest && activeRecord.status === "pending_review"
                ? "Other destination..."
                : activeRecord.status === "approved"
                  ? "Update & Save to..."
                  : "Approve & Save..."}
            </button>
          </div>
        </div>

        {banner && (
          <div role="status" className="alert-banner ok">
            <span style={{ flex: 1 }}>{banner.text}</span>
            {banner.tab && onNavigate && (
              <button type="button" className="btn-link" onClick={() => onNavigate(banner.tab!)}>
                Open {banner.tabLabel}
              </button>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="alert-banner error">
            {error}
          </div>
        )}

        {activeRecord.warnings?.length > 0 && (
          <div className="alert-banner warn">
            <AlertTriangle />
            <div>
              {activeRecord.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          </div>
        )}

        <div className={showPreview ? "ocr-split" : "ocr-split ocr-split--single"}>
          {showPreview && (
            <div className="card" style={{ marginBottom: 0 }}>
              <div className="row between" style={{ marginBottom: "0.55rem" }}>
                <strong>Original Receipt / Scan</strong>
                <span className="small muted">{activeRecord.pageCount} page{activeRecord.pageCount === 1 ? "" : "s"}</span>
              </div>
              <SourcePreviewPanel token={token} documentId={activeRecord.documentId} />
            </div>
          )}

          {/* QuickBooks Bill / Expense Voucher */}
          <div className="qb-voucher">
            <div className="qb-voucher-head">
              <div style={{ display: "grid", gap: "0.2rem" }}>
                <span className="qb-voucher-total-label">
                  {KIND_LABEL[draft.documentKind] ?? draft.documentKind}
                  {currentStoreName ? ` · ${storeLabel(currentStoreName)}` : ""}
                </span>
                <h1 className="page-title" style={{ margin: 0 }}>
                  {draft.vendor || activeRecord.fileName}
                </h1>
                <div className="small muted">
                  {draft.referenceNumber ? `Ref #${draft.referenceNumber}` : "No ref # detected"}
                  {draft.documentDate ? ` · Date ${shortDate(draft.documentDate)}` : ""}
                  {draft.dueDate ? ` · Due ${shortDate(draft.dueDate)}` : ""}
                </div>
              </div>

              <div className="qb-voucher-total-box">
                <div className="qb-voucher-total-label">Amount Total</div>
                <div className="qb-voucher-total-amt">{displayGrandTotal}</div>
              </div>
            </div>

            {!canEdit ? (
              <div style={{ padding: "1rem 1.25rem", borderBottom: "1px solid var(--border)" }}>
                <div className="ocr-summary-grid">
                  <div className="ocr-stat-card">
                    <span className="ocr-stat-label">Vendor / Payee</span>
                    <span className="ocr-stat-value">{draft.vendor || <span className="muted">Not detected</span>}</span>
                  </div>
                  <div className="ocr-stat-card">
                    <span className="ocr-stat-label">Category</span>
                    <span className="ocr-stat-value">{KIND_LABEL[draft.documentKind] ?? draft.documentKind}</span>
                  </div>
                  <div className="ocr-stat-card">
                    <span className="ocr-stat-label">Store</span>
                    <span className="ocr-stat-value">{currentStoreName ? storeLabel(currentStoreName) : "Unassigned"}</span>
                  </div>
                  <div className="ocr-stat-card">
                    <span className="ocr-stat-label">Bill / Ref #</span>
                    <span className="ocr-stat-value">{draft.referenceNumber || "—"}</span>
                  </div>
                  <div className="ocr-stat-card">
                    <span className="ocr-stat-label">Bill Date / Due</span>
                    <span className="ocr-stat-value">
                      {draft.documentDate ? shortDate(draft.documentDate) : "—"}
                      {draft.dueDate ? ` → ${shortDate(draft.dueDate)}` : ""}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ padding: "1rem 1.25rem", borderBottom: "1px solid var(--border)", background: "var(--surface-subtle)" }}>
                <div className="form-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))" }}>
                  <label>
                    Vendor / Payee
                    <input value={draft.vendor} onChange={(e) => setDraft({ ...draft, vendor: e.target.value })} placeholder="Vendor name" />
                  </label>
                  <label>
                    Category
                    <select value={draft.documentKind} onChange={(e) => setDraft({ ...draft, documentKind: e.target.value as DocKind })}>
                      {DOC_KINDS.map((k) => (
                        <option key={k.key} value={k.key}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Store
                    <select value={draft.locationId} onChange={(e) => setDraft({ ...draft, locationId: e.target.value })}>
                      <option value="">Unassigned / General</option>
                      {locations.map((loc) => (
                        <option key={loc.id} value={loc.id}>
                          {storeLabel(loc)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Invoice / Reference #
                    <input value={draft.referenceNumber} onChange={(e) => setDraft({ ...draft, referenceNumber: e.target.value })} />
                  </label>
                  <label>
                    Bill Date
                    <input type="date" value={draft.documentDate} onChange={(e) => setDraft({ ...draft, documentDate: e.target.value })} />
                  </label>
                  <label>
                    Due Date
                    <input type="date" value={draft.dueDate} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })} />
                  </label>
                  <label>
                    Subtotal ($)
                    <input value={draft.subtotal} onChange={(e) => setDraft({ ...draft, subtotal: e.target.value })} />
                  </label>
                  <label>
                    Tax ($)
                    <input value={draft.tax} onChange={(e) => setDraft({ ...draft, tax: e.target.value })} />
                  </label>
                  <label>
                    Total ($)
                    <input value={draft.total} onChange={(e) => setDraft({ ...draft, total: e.target.value })} />
                  </label>
                  <label>
                    Memo
                    <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="Optional memo" />
                  </label>
                </div>
              </div>
            )}

            <div className="row between" style={{ padding: "0 1.25rem", borderBottom: "1px solid var(--border)", flexWrap: "wrap", gap: "0.5rem" }}>
              <div className="tabs-underline">
                <button type="button" className={detailTab === "lines" ? "active" : ""} onClick={() => setDetailTab("lines")}>
                  Item Details ({draft.lineItems.length})
                </button>
                <button type="button" className={detailTab === "tables" ? "active" : ""} onClick={() => setDetailTab("tables")}>
                  Scan Tables ({draft.detectedTables.length})
                </button>
                <button type="button" className={detailTab === "fields" ? "active" : ""} onClick={() => setDetailTab("fields")}>
                  Extracted Fields ({draft.extractedFields.length})
                </button>
                <button type="button" className={detailTab === "raw" ? "active" : ""} onClick={() => setDetailTab("raw")}>
                  Raw OCR Text
                </button>
              </div>

              {detailTab === "lines" && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowAllCols((v) => !v)}>
                  {showAllCols ? "Hide blank columns" : `Show all columns (${ALL_LINE_COLUMNS.length})`}
                </button>
              )}
            </div>

            <div style={{ padding: "1rem 1.25rem" }}>
              {detailTab === "lines" && (
                <div>
                  {draft.lineItems.length === 0 ? (
                    <Empty title="No line-item rows extracted automatically">
                      <span>Check "Scan Tables" or "Extracted Fields", or click "Edit details" to add rows manually.</span>
                    </Empty>
                  ) : (
                    <div className="table-wrap">
                      <table className="field-table ocr-table-compact">
                        <thead>
                          <tr>
                            <th>#</th>
                            {visibleColumns.map((c) => (
                              <th key={c.key} className={c.num ? "num" : undefined}>
                                {c.label}
                              </th>
                            ))}
                            <th className="num">Pg</th>
                            {canEdit && <th />}
                          </tr>
                        </thead>
                        <tbody>
                          {draft.lineItems.map((row, rowIdx) => (
                            <tr key={rowIdx}>
                              <td className="small muted">{rowIdx + 1}</td>
                              {visibleColumns.map((c) => (
                                <td key={c.key} className={!canEdit && c.num ? "num" : undefined}>
                                  {canEdit ? (
                                    <input
                                      aria-label={`Row ${rowIdx + 1} ${c.label}`}
                                      value={row[c.key] ?? ""}
                                      style={{ minWidth: c.key === "description" ? 180 : 72 }}
                                      onChange={(e) =>
                                        setDraft({
                                          ...draft,
                                          lineItems: draft.lineItems.map((it, j) =>
                                            j === rowIdx ? { ...it, [c.key]: e.target.value } : it,
                                          ),
                                        })
                                      }
                                    />
                                  ) : (
                                    <span>{row[c.key] || "—"}</span>
                                  )}
                                </td>
                              ))}
                              <td className="num small muted">{row.page}</td>
                              {canEdit && (
                                <td>
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    aria-label={`Remove row ${rowIdx + 1}`}
                                    onClick={() =>
                                      setDraft({
                                        ...draft,
                                        lineItems: draft.lineItems.filter((_, j) => j !== rowIdx),
                                      })
                                    }
                                  >
                                    <Trash2 />
                                  </button>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ marginTop: "0.75rem" }}
                      onClick={() => setDraft({ ...draft, lineItems: [...draft.lineItems, blankLineItem()] })}
                    >
                      <Plus />
                      Add line
                    </button>
                  )}
                </div>
              )}

              {detailTab === "tables" && (
                <div className="stack">
                  {draft.detectedTables.length === 0 ? (
                    <Empty title="No multi-column tables detected on this scan" />
                  ) : (
                    draft.detectedTables.map((tbl, tIdx) => (
                      <div key={tIdx} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.75rem" }}>
                        <div className="row between" style={{ marginBottom: "0.5rem" }}>
                          <strong>{tbl.title}</strong>
                          <span className="small muted">Page {tbl.page}</span>
                        </div>
                        <div className="table-wrap">
                          <table className="field-table ocr-table-compact">
                            <thead>
                              <tr>
                                {tbl.headers.map((h, hIdx) => (
                                  <th key={hIdx}>{h || `Col ${hIdx + 1}`}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {tbl.rows.map((cells, rIdx) => (
                                <tr key={rIdx}>
                                  {tbl.headers.map((_, cIdx) => (
                                    <td key={cIdx}>
                                      {canEdit ? (
                                        <input
                                          aria-label={`Table ${tIdx + 1} row ${rIdx + 1} col ${cIdx + 1}`}
                                          value={cells[cIdx] ?? ""}
                                          onChange={(e) =>
                                            setDraft({
                                              ...draft,
                                              detectedTables: draft.detectedTables.map((tb, j) =>
                                                j === tIdx
                                                  ? {
                                                      ...tb,
                                                      rows: tb.rows.map((rw, rj) =>
                                                        rj === rIdx
                                                          ? tb.headers.map((_, cj) => (cj === cIdx ? e.target.value : (rw[cj] ?? "")))
                                                          : rw,
                                                      ),
                                                    }
                                                  : tb,
                                              ),
                                            })
                                          }
                                        />
                                      ) : (
                                        <span>{cells[cIdx] || "—"}</span>
                                      )}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {detailTab === "fields" && (
                <div>
                  <div className="table-wrap">
                    <table className="field-table ocr-table-compact">
                      <thead>
                        <tr>
                          <th>Field</th>
                          <th>Value</th>
                          <th>Source Evidence</th>
                        </tr>
                      </thead>
                      <tbody>
                        {draft.extractedFields.map((f, fIdx) => (
                          <tr key={`${f.key}-${fIdx}`}>
                            <td style={{ fontWeight: 600 }}>{f.label}</td>
                            <td>
                              {canEdit ? (
                                <input
                                  aria-label={f.label}
                                  value={f.value}
                                  onChange={(e) =>
                                    setDraft({
                                      ...draft,
                                      extractedFields: draft.extractedFields.map((it, j) =>
                                        j === fIdx ? { ...it, value: e.target.value } : it,
                                      ),
                                    })
                                  }
                                />
                              ) : (
                                <span>{f.value}</span>
                              )}
                            </td>
                            <td className="evidence" title={f.evidence}>
                              {f.evidence || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {canEdit && (
                    <div className="line-editor-row two" style={{ marginTop: "0.75rem" }}>
                      <input
                        placeholder="Field label"
                        value={newField.label}
                        onChange={(e) => setNewField({ ...newField, label: e.target.value })}
                      />
                      <input
                        placeholder="Field value"
                        value={newField.value}
                        onChange={(e) => setNewField({ ...newField, value: e.target.value })}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Add extracted field"
                        disabled={!newField.label.trim() || !newField.value.trim()}
                        onClick={() => {
                          const slug =
                            newField.label
                              .trim()
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "_")
                              .replace(/^_|_$/g, "") || "custom";
                          setDraft({
                            ...draft,
                            extractedFields: [
                              ...draft.extractedFields,
                              { key: `custom_${slug}`, label: newField.label.trim(), value: newField.value.trim(), type: "text" },
                            ],
                          });
                          setNewField({ label: "", value: "" });
                        }}
                      >
                        <Plus />
                      </button>
                    </div>
                  )}
                </div>
              )}

              {detailTab === "raw" && (
                <pre className="text-preview" style={{ maxHeight: 520 }}>
                  {activeRecord.rawText || "No text extracted."}
                </pre>
              )}
            </div>

            <div className="qb-voucher-totals-foot">
              <div className="qb-totals-stack">
                {draft.lineItems.length > 0 && (
                  <div className="qb-totals-row">
                    <span>Lines sum ({draft.lineItems.length} rows)</span>
                    <strong className="mono">{money(lineAmountSum)}</strong>
                  </div>
                )}
                {draft.subtotal && (
                  <div className="qb-totals-row">
                    <span>Subtotal</span>
                    <strong className="mono">{money(draft.subtotal)}</strong>
                  </div>
                )}
                {draft.tax && (
                  <div className="qb-totals-row">
                    <span>Tax</span>
                    <strong className="mono">{money(draft.tax)}</strong>
                  </div>
                )}
                <div className="qb-totals-row grand">
                  <span>Total</span>
                  <span className="mono">
                    {displayGrandTotal}
                    {hasTotalDiff ? " *" : ""}
                  </span>
                </div>
                {hasTotalDiff && <span className="small muted">* Line sum differs from document total</span>}
              </div>
            </div>

            <div
              className="row"
              style={{
                gap: "0.6rem",
                padding: "0.85rem 1.25rem",
                borderTop: "1px solid var(--border)",
                background: "var(--surface)",
              }}
            >
              {activeRecord.status === "pending_review" && (
                <button type="button" className="btn btn-sm btn-ghost" disabled={saving} onClick={() => void rejectRecord()}>
                  Exclude
                </button>
              )}
              {confirmDeleteId === activeRecord.id ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={deletingId === activeRecord.id}
                    onClick={() => void deleteRecordById(activeRecord.id, activeRecord.fileName)}
                  >
                    {deletingId === activeRecord.id ? "Deleting..." : "Confirm delete"}
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDeleteId(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDeleteId(activeRecord.id)}>
                  <Trash2 />
                  Delete
                </button>
              )}
              <span className="spacer" />
              <button type="button" className="btn btn-primary" disabled={saving} onClick={() => openSavePrompt()}>
                <CheckCircle2 />
                {activeRecord.status === "approved" ? "Update & Post to..." : "Save & Post..."}
              </button>
            </div>
          </div>
        </div>

        {showDestSheet && (
          <Sheet
            title="Where should this transaction post?"
            subtitle="All extracted columns remain saved in Receipts & OCR, and can also file into another BusinessOS ledger."
            onClose={() => !saving && setShowDestSheet(false)}
            footer={
              <>
                <button type="button" className="btn" disabled={saving} onClick={() => setShowDestSheet(false)}>
                  Cancel
                </button>
                {hasAnotherPending && (
                  <button
                    type="button"
                    className="btn"
                    disabled={saving}
                    onClick={() =>
                      void executeApprove(destChoice, destLocationId, {
                        createObligation,
                        autoCreateProducts,
                        goNext: true,
                        viaSheet: true,
                      })
                    }
                  >
                    {saving ? "Posting..." : "Post & Next Review"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() =>
                    void executeApprove(destChoice, destLocationId, {
                      createObligation,
                      autoCreateProducts,
                      goNext: false,
                      viaSheet: true,
                    })
                  }
                >
                  {saving ? "Posting..." : "Post & Return"}
                </button>
              </>
            }
          >
            {destError && (
              <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
                {destError}
              </div>
            )}

            <label>
              Store / Location
              <select value={destLocationId} onChange={(e) => setDestLocationId(e.target.value)}>
                <option value="">{destChoice === "ocr_records" ? "Optional — all stores / general" : "Pick a store"}</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {storeLabel(loc)}
                  </option>
                ))}
              </select>
            </label>

            <div className="stack" style={{ gap: "0.55rem" }}>
              <p className="section-label" style={{ margin: 0 }}>
                Choose destination ledger
              </p>
              {DESTINATIONS.map((opt) => (
                <label
                  key={opt.key}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "auto 1fr",
                    gap: "0.25rem 0.65rem",
                    padding: "0.7rem 0.85rem",
                    border: `1px solid ${destChoice === opt.key ? "var(--primary)" : "var(--border)"}`,
                    borderRadius: 10,
                    background: destChoice === opt.key ? "var(--primary-soft)" : "var(--surface-solid)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="radio"
                    name="ocr-destination"
                    checked={destChoice === opt.key}
                    onChange={() => setDestChoice(opt.key)}
                    style={{ width: "auto", minHeight: "auto", marginTop: 3 }}
                  />
                  <div>
                    <div style={{ fontWeight: 700 }}>{opt.title}</div>
                    <div className="small muted">{opt.desc}</div>
                  </div>
                </label>
              ))}
            </div>

            {destChoice === "vault" && (
              <label style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <input
                  type="checkbox"
                  checked={createObligation}
                  onChange={(e) => setCreateObligation(e.target.checked)}
                  style={{ width: "auto", minHeight: "auto" }}
                />
                <span>Also add due-date / renewal reminder in Bills &amp; Renewals</span>
              </label>
            )}

            {destChoice === "inventory_receipt" && (
              <label style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <input
                  type="checkbox"
                  checked={autoCreateProducts}
                  onChange={(e) => setAutoCreateProducts(e.target.checked)}
                  style={{ width: "auto", minHeight: "auto" }}
                />
                <span>Auto-add unrecognized items into Inventory catalog</span>
              </label>
            )}
          </Sheet>
        )}
      </div>
    );
  }

  // ==================== QUICKBOOKS RECEIPTS LEDGER & CAPTURE TAB ====================
  const allPendingSelected = pendingInView.length > 0 && pendingInView.every((r) => selectedIds.includes(r.id));

  return (
    <div className="stack" style={{ gap: "1rem" }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Receipts &amp; OCR Bookkeeping</h1>
          <p className="page-subtitle">
            Drop invoices or snap receipts, review extracted columns, and post straight into your BusinessOS books.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => void downloadCsv()}>
            <Download />
            Export CSV
          </button>
        </div>
      </div>

      {banner && (
        <div role="status" className="alert-banner ok">
          <span style={{ flex: 1 }}>{banner.text}</span>
          {banner.tab && onNavigate && (
            <button type="button" className="btn-link" onClick={() => onNavigate(banner.tab!)}>
              Open {banner.tabLabel}
            </button>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="alert-banner error">
          {error}
        </div>
      )}

      <div className="card" style={{ marginBottom: 0 }}>
        <div className="qb-steps-bar">
          <div className="qb-step-chip">
            <span className="qb-step-num">1</span>
            <span>Drop PDFs or photos</span>
          </div>
          <div className="qb-step-chip">
            <span className="qb-step-num">2</span>
            <span>Verify extracted columns</span>
          </div>
          <div className="qb-step-chip">
            <span className="qb-step-num">3</span>
            <span>Post to Bills, Fuel, or Stock</span>
          </div>
        </div>

        <div className="row between" style={{ marginBottom: "0.75rem", flexWrap: "wrap", gap: "0.75rem" }}>
          <div className="row" style={{ gap: "0.6rem" }}>
            <span className="small muted" style={{ fontWeight: 700 }}>
              OCR Engine:
            </span>
            <div className="segmented" style={{ margin: 0 }}>
              <button
                type="button"
                className={scanMode === "hybrid" ? "active" : ""}
                onClick={() => setScanMode("hybrid")}
                title="Best for multi-column invoices and complex PDF tables"
              >
                <Sparkles size={14} />
                <span>Smart Tables</span>
              </button>
              <button
                type="button"
                className={scanMode === "rapidocr" ? "active" : ""}
                onClick={() => setScanMode("rapidocr")}
                title="Fastest scan for thermal slips and simple photos"
              >
                <Zap size={14} />
                <span>Fast Text</span>
              </button>
              <button
                type="button"
                className={scanMode === "openai" ? "active" : ""}
                onClick={() => setScanMode("openai")}
                title={
                  readerInfo?.openAIConfigured
                    ? `Send uploaded file to ChatGPT (${readerInfo.model}) for structured extraction`
                    : "Requires OPENAI_API_KEY in server environment (falls back to Local OCR if unset)"
                }
              >
                <Sparkles size={14} />
                <span>{readerInfo?.openAIConfigured ? "ChatGPT AI" : "ChatGPT AI (Key needed)"}</span>
              </button>
            </div>
            {scanMode === "openai" && !readerInfo?.openAIConfigured && (
              <span className="small muted">Add OPENAI_API_KEY on server to enable cloud extraction (uses Local OCR automatically meanwhile)</span>
            )}
          </div>

          {!selectedLocationId && (
            <div className="row" style={{ gap: "0.5rem" }}>
              <span className="small muted">Store:</span>
              <select
                aria-label="Store for scan"
                value={uploadStoreId}
                onChange={(e) => setUploadStoreId(e.target.value)}
                style={{ minWidth: 210 }}
              >
                <option value="">Assign when posting</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {storeLabel(loc)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div
          className={`upload-zone${dragging ? " dragging" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files?.length) void scanFiles(e.dataTransfer.files);
          }}
        >
          <div className="upload-zone-info">
            <div className="upload-icon">
              <ScanText />
            </div>
            <div>
              <div className="upload-title">Upload or drag receipts, bills &amp; PDF invoices here</div>
              <div className="upload-sub">Scans run in the background (PDF, JPG, PNG, TIFF, HEIC up to 15 MB) so you can keep working.</div>
            </div>
          </div>

          <div className="upload-zone-actions">
            <button type="button" className="btn" disabled={uploading} onClick={() => cameraRef.current?.click()}>
              <Camera />
              Take photo
            </button>
            <button type="button" className="btn btn-primary" disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Upload />
              {uploading ? "Uploading..." : "Upload Receipts"}
            </button>
          </div>

          <input
            ref={fileRef}
            type="file"
            multiple
            accept={UPLOAD_ACCEPT}
            disabled={uploading}
            style={{ display: "none" }}
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              void scanFiles(files);
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            disabled={uploading}
            style={{ display: "none" }}
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              void scanFiles(files);
            }}
          />
        </div>
      </div>

      {activeScans.length > 0 && (
        <div className="ocr-scan-strip" role="status">
          <strong className="small">Background Scans:</strong>
          {activeScans.map((job) => (
            <div key={job.jobId} className="ocr-scan-pill">
              {(job.status === "queued" || job.status === "extracting") && (
                <>
                  <Loader2 size={14} className="spin" />
                  <span>
                    {job.fileName} · {job.mode === "openai" ? "ChatGPT" : job.mode === "rapidocr" ? "Fast" : "Smart"} ({job.elapsedSec}s)
                  </span>
                </>
              )}
              {job.status === "needs_review" && job.recordId && (
                <>
                  <CheckCircle2 size={14} style={{ color: "var(--ok)" }} />
                  <span>{job.fileName} ready</span>
                  <button type="button" className="btn-link" onClick={() => void openRecord(job.recordId!)}>
                    Review
                  </button>
                </>
              )}
              {job.status === "failed" && (
                <>
                  <AlertTriangle size={14} style={{ color: "var(--danger)" }} />
                  <span>
                    {job.fileName}: {job.error}
                  </span>
                </>
              )}
              {(job.status === "needs_review" || job.status === "failed") && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Dismiss scan notification"
                  onClick={() => setActiveScans((prev) => prev.filter((x) => x.jobId !== job.jobId))}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {records && records.length > 0 && (
        <section className="qb-widget">
          <div className="qb-widget-head">
            <span className="qb-widget-title">Receipt Capture Progress</span>
            <span className="small muted">
              {kpis.pendingCount} for review · {kpis.approvedCount} posted · {kpis.rejectedCount} excluded
            </span>
          </div>
          <SegmentedMeterBar
            segments={[
              {
                key: "pending",
                label: `For Review (${kpis.pendingCount})`,
                value: Math.max(kpis.pendingSum, kpis.pendingCount),
                displayValue: money(kpis.pendingSum),
                color: "#e97700",
                onClick: () => setStatusFilter("pending_review"),
              },
              {
                key: "posted",
                label: `Posted (${kpis.approvedCount})`,
                value: Math.max(kpis.approvedSum, kpis.approvedCount),
                displayValue: money(kpis.approvedSum),
                color: "#2ca01c",
                onClick: () => setStatusFilter("approved"),
              },
              {
                key: "excluded",
                label: `Excluded (${kpis.rejectedCount})`,
                value: kpis.rejectedCount,
                displayValue: String(kpis.rejectedCount),
                color: "#94a3b8",
                onClick: () => setStatusFilter("rejected"),
              },
            ]}
          />
        </section>
      )}

      <div className="card flush">
        <div
          className="card-header"
          style={{ paddingBottom: 0, alignItems: "flex-end", flexWrap: "wrap", gap: "0.75rem" }}
        >
          <div className="tabs-underline">
            {(
              [
                ["", "All Receipts"],
                ["pending_review", "For Review"],
                ["approved", "Posted"],
                ["rejected", "Excluded"],
              ] as const
            ).map(([key, label]) => (
              <button key={label} type="button" className={statusFilter === key ? "active" : ""} onClick={() => setStatusFilter(key)}>
                {label}
              </button>
            ))}
          </div>

          <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap", paddingBottom: "0.55rem" }}>
            {selectedIds.length > 0 && (
              <button type="button" className="btn btn-sm btn-primary" disabled={bulkBusy} onClick={() => void bulkApproveSelected()}>
                <Check />
                {bulkBusy ? "Posting..." : `Post ${selectedIds.length} to OCR Books`}
              </button>
            )}
            <input
              type="search"
              placeholder="Search vendor, invoice #, or file..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ maxWidth: 270 }}
            />
          </div>
        </div>

        {!records ? (
          <TableSkeleton columns={10} rows={6} compact />
        ) : records.length === 0 ? (
          <Empty title="No receipts in this view">
            <span>Drop a PDF or receipt photo above to extract columns and post it to your books.</span>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="ocr-table-compact">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    {pendingInView.length > 0 && (
                      <input
                        type="checkbox"
                        aria-label="Select all pending scans"
                        checked={allPendingSelected}
                        style={{ width: "auto", minHeight: "auto" }}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedIds(pendingInView.map((r) => r.id));
                          } else {
                            setSelectedIds([]);
                          }
                        }}
                      />
                    )}
                  </th>
                  <th>Date</th>
                  <th>Vendor / Document</th>
                  <th>Category</th>
                  <th>Store</th>
                  <th>Ref #</th>
                  <th className="num">Rows</th>
                  <th className="num">Total</th>
                  <th>Ledger</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => {
                  const st = STATUS_BADGE[r.status] ?? { label: r.status, tone: "neutral" as Tone };
                  const itemsCount = Array.isArray(r.lineItems) ? r.lineItems.length : 0;
                  const isSelected = selectedIds.includes(r.id);
                  return (
                    <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => void openRecord(r.id)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        {r.status === "pending_review" ? (
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.fileName}`}
                            checked={isSelected}
                            style={{ width: "auto", minHeight: "auto" }}
                            onChange={(e) => {
                              setSelectedIds((prev) =>
                                e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                              );
                            }}
                          />
                        ) : null}
                      </td>
                      <td className="small">{r.documentDate ? shortDate(r.documentDate) : dateTime(r.createdAt).split(",")[0]}</td>
                      <td>
                        <div style={{ fontWeight: 700 }}>{r.vendor || r.fileName}</div>
                        <div className="small muted">
                          {r.vendor ? `${r.fileName} · ` : ""}
                          {r.pageCount} pg
                          {r.ocrConfidence !== null ? ` · ${r.ocrConfidence}%` : ""}
                        </div>
                      </td>
                      <td className="small">{KIND_LABEL[r.documentKind] ?? r.documentKind}</td>
                      <td>{r.location ? storeLabel(r.location) : <span className="muted">—</span>}</td>
                      <td className="small mono">{r.referenceNumber || <span className="muted">—</span>}</td>
                      <td className="num">{itemsCount}</td>
                      <td className="num" style={{ fontWeight: 700 }}>
                        {r.total ? money(r.total) : <span className="muted">—</span>}
                      </td>
                      <td className="small">
                        {r.saveDestination ? (
                          DEST_LABEL[r.saveDestination] ?? r.saveDestination
                        ) : (
                          <span className="muted">Unposted</span>
                        )}
                      </td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="row" style={{ gap: "0.35rem", flexWrap: "nowrap", justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            className={`btn btn-sm${r.status === "pending_review" ? " btn-primary" : ""}`}
                            onClick={() => void openRecord(r.id)}
                          >
                            {r.status === "pending_review" ? "Review" : "Open"}
                          </button>
                          {confirmDeleteId === r.id ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                disabled={deletingId === r.id}
                                onClick={() => void deleteRecordById(r.id, r.fileName)}
                              >
                                {deletingId === r.id ? "..." : "Delete"}
                              </button>
                              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDeleteId(null)}>
                                No
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`Delete ${r.fileName}`}
                              onClick={() => setConfirmDeleteId(r.id)}
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
