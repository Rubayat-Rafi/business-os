import { useCallback, useEffect, useRef, useState } from "react";
import { BrowserMultiFormatReader, type IScannerControls } from "@zxing/browser";
import {
  Camera,
  CameraOff,
  FileUp,
  ImagePlus,
  PackagePlus,
  Pencil,
  ScanBarcode,
  Search,
  Sparkles,
} from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { fileToBase64, inferMimeType } from "../components/PdfDropSave.tsx";
import { Badge, Empty, TableSkeleton, dateTime, money, storeLabel } from "../components/ui.tsx";

interface ScanBalance {
  locationId: string;
  locationCode: string;
  locationName: string;
  inventoryAuthorityMode: string;
  authoritativeSource: string;
  freshnessUtc: string | null;
  onHandEaches: string;
  shouldReorder: boolean;
  suggestedOrderEaches: string;
  lastReceivedUtc: string | null;
  lastSoldUtc: string | null;
  lastCountedUtc: string | null;
}

interface ScanMovement {
  id: string;
  movementType: string;
  quantityDeltaEaches: string;
  note: string | null;
  occurredAtUtc: string;
  location: { id: string; code: string; name: string };
}

interface ScanReceipt {
  id: string;
  receiptId: string;
  referenceNumber: string;
  status: string;
  createdAt: string;
  location: { id: string; code: string; name: string };
  receivedQuantity: string;
  receivedUnit: string;
  unitCost: string | null;
}

interface ExternalSuggestion {
  source: string;
  upc: string;
  name: string;
  brand: string | null;
  quantity: string | null;
  category: string | null;
  imageUrl: string | null;
}

interface ScanProduct {
  id: string;
  sku: string;
  upc: string | null;
  name: string;
  baseUnit: string;
  casePackSize: number | null;
  customFields: Record<string, unknown>;
  packageConversions: Array<{ id: string; fromUnit: string; toUnit: string; multiplier: number }>;
  createdAt: string;
  updatedAt: string;
}

interface ScanResponse {
  found: boolean;
  scannedCode: string;
  normalizedDigits: string | null;
  product: ScanProduct | null;
  totalOnHandEaches: string;
  balances: ScanBalance[];
  recentMovements: ScanMovement[];
  recentReceipts: ScanReceipt[];
  externalSuggestion: ExternalSuggestion | null;
}

interface InvoicePreviewItem {
  key: string;
  sku: string;
  upc: string | null;
  name: string;
  size: string | null;
  casePackSize: number | null;
  totalCases: number;
  casePrice: string | null;
  bottleCost: string | null;
  vendor: string | null;
  occurrences: number;
  existingProductId: string | null;
}

interface InvoicePreviewResponse {
  fileName: string;
  pages: number;
  vendor: string | null;
  rowCount: number;
  items: InvoicePreviewItem[];
  warnings: string[];
}

type LocationOption = { id: string; code: string; name: string; inventoryAuthorityMode: string };
type QuickAction = "receive" | "count" | "adjust";

const MOVEMENT_LABEL: Record<string, string> = {
  opening_balance: "Starting stock",
  confirmed_receipt: "Delivery received",
  pos_sale: "Sold",
  pos_return: "Returned",
  transfer_in: "Moved in from a store",
  transfer_out: "Moved to a store",
  physical_count_adjustment: "Count",
  shrinkage_damage: "Damaged or lost",
  compensating_correction: "Correction",
};

function stockDate(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 1046;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
    window.setTimeout(() => void ctx.close().catch(() => undefined), 220);
  } catch {
    // Ignore audio errors on restricted browsers
  }
}

export function ProductScannerPanel({
  token,
  locations,
  selectedLocationId,
  onChanged,
}: {
  token: string;
  locations: LocationOption[];
  selectedLocationId: string;
  onChanged: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoRef = useRef<HTMLInputElement | null>(null);
  const invoicePdfRef = useRef<HTMLInputElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const keepScanningRef = useRef(false);

  const [codeInput, setCodeInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<ScanResponse | null>(null);
  const [history, setHistory] = useState<Array<{ code: string; label: string; found: boolean }>>([]);

  // Camera state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [keepScanning, setKeepScanning] = useState(false);

  // Feedback
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busyAction, setBusyAction] = useState(false);

  // Edit existing product state
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editUpc, setEditUpc] = useState("");
  const [editCasePack, setEditCasePack] = useState("");

  // Quick action state
  const [actionTab, setActionTab] = useState<QuickAction>("receive");
  const [actionStoreId, setActionStoreId] = useState(selectedLocationId || locations[0]?.id || "");
  const [receiveQty, setReceiveQty] = useState("1");
  const [receiveUnit, setReceiveUnit] = useState<"case" | "each">("case");
  const [receiveRef, setReceiveRef] = useState("");
  const [receiveCost, setReceiveCost] = useState("");
  const [confirmNow, setConfirmNow] = useState(true);

  const [countEaches, setCountEaches] = useState("");
  const [countReason, setCountReason] = useState("Scanner shelf count");

  const [adjType, setAdjType] = useState<"shrinkage_damage" | "transfer_out" | "compensating_correction">("shrinkage_damage");
  const [adjQty, setAdjQty] = useState("1");
  const [transferDestId, setTransferDestId] = useState(locations[1]?.id || locations[0]?.id || "");
  const [adjReason, setAdjReason] = useState("Damaged or lost");

  // Quick-add new product state
  const [newSku, setNewSku] = useState("");
  const [newUpc, setNewUpc] = useState("");
  const [newName, setNewName] = useState("");
  const [newUnit, setNewUnit] = useState("each");
  const [newCasePack, setNewCasePack] = useState("");

  // Invoice PDF bulk product import state
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoicePreview, setInvoicePreview] = useState<InvoicePreviewResponse | null>(null);
  const [selectedImportKeys, setSelectedImportKeys] = useState<Set<string>>(new Set());
  const [importReceive, setImportReceive] = useState(false);
  const [importConfirm, setImportConfirm] = useState(true);
  const [importStoreId, setImportStoreId] = useState(selectedLocationId || locations[0]?.id || "");
  const [importingProducts, setImportingProducts] = useState(false);

  useEffect(() => {
    keepScanningRef.current = keepScanning;
  }, [keepScanning]);

  useEffect(() => {
    if (selectedLocationId) {
      setActionStoreId(selectedLocationId);
      setImportStoreId(selectedLocationId);
    } else if (!actionStoreId && locations[0]) {
      setActionStoreId(locations[0].id);
      if (!importStoreId) setImportStoreId(locations[0].id);
    }
  }, [selectedLocationId, locations, actionStoreId, importStoreId]);

  useEffect(() => {
    const srcId = selectedLocationId || actionStoreId || locations[0]?.id || "";
    setTransferDestId((cur) => {
      if (cur && cur !== srcId && locations.some((l) => l.id === cur)) return cur;
      return locations.find((l) => l.id !== srcId)?.id ?? "";
    });
  }, [selectedLocationId, actionStoreId, locations]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const stopCamera = useCallback(() => {
    try {
      controlsRef.current?.stop();
    } catch {
      // ignore stop errors
    }
    controlsRef.current = null;
    const video = videoRef.current;
    if (video?.srcObject instanceof MediaStream) {
      for (const track of video.srcObject.getTracks()) {
        track.stop();
      }
      video.srcObject = null;
    }
    setCameraActive(false);
    setCameraStarting(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const hydrateAfterResult = useCallback((res: ScanResponse) => {
    setEditing(false);
    if (res.found && res.product) {
      setEditName(res.product.name);
      setEditUpc(res.product.upc ?? "");
      setEditCasePack(res.product.casePackSize ? String(res.product.casePackSize) : "");
      setReceiveUnit(res.product.casePackSize ? "case" : "each");
      setCountEaches("");
    } else {
      const digits = res.normalizedDigits;
      setNewUpc(digits || res.scannedCode);
      setNewSku(digits ? `UPC-${digits.slice(-8)}` : res.scannedCode);
      if (res.externalSuggestion) {
        const { brand, name, quantity } = res.externalSuggestion;
        const prefix = brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ` : "";
        const suffix = quantity && !name.toLowerCase().includes(quantity.toLowerCase()) ? ` (${quantity})` : "";
        setNewName(`${prefix}${name}${suffix}`.trim().slice(0, 160));
      } else {
        setNewName("");
      }
      setNewUnit("each");
      setNewCasePack("");
    }
  }, []);

  const scanCode = useCallback(
    async (raw: string, opts?: { silentBeep?: boolean }) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      setCodeInput(trimmed);
      setSearching(true);
      setError("");
      setMessage("");
      try {
        const qs = new URLSearchParams();
        if (selectedLocationId) qs.set("locationId", selectedLocationId);
        const res = await apiRequest<ScanResponse>(
          `/inventory/scan/${encodeURIComponent(trimmed)}${qs.toString() ? `?${qs.toString()}` : ""}`,
          { token },
        );
        setResult(res);
        hydrateAfterResult(res);
        if (!opts?.silentBeep) playScanBeep();
        setHistory((prev) => {
          const entry = {
            code: res.scannedCode,
            label: res.found && res.product ? res.product.name : res.scannedCode,
            found: res.found,
          };
          return [entry, ...prev.filter((h) => h.code !== entry.code)].slice(0, 6);
        });
      } catch (err) {
        setError(errorText(err));
      } finally {
        setSearching(false);
      }
    },
    [token, selectedLocationId, hydrateAfterResult],
  );

  const startCamera = useCallback(
    async (preferredDeviceId?: string) => {
      setCameraError("");
      setError("");
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "Live camera scanning requires HTTPS or localhost in this browser. You can still use a USB/Bluetooth scanner, type a code, or upload a barcode photo.",
        );
        return;
      }
      stopCamera();
      setCameraStarting(true);
      setCameraActive(true);
      try {
        const reader = new BrowserMultiFormatReader();
        const videoDevices = await BrowserMultiFormatReader.listVideoInputDevices();
        setDevices(videoDevices);

        let chosenId = preferredDeviceId || deviceId;
        if (!chosenId && videoDevices.length > 0) {
          const rear = videoDevices.find((d) => /back|rear|environment/i.test(d.label));
          chosenId = rear?.deviceId ?? videoDevices[videoDevices.length - 1]!.deviceId;
          setDeviceId(chosenId);
        }

        if (!videoRef.current) {
          throw new Error("Camera preview element is not ready.");
        }

        const controls = await reader.decodeFromVideoDevice(chosenId || undefined, videoRef.current, (decoded) => {
          if (!decoded) return;
          const text = decoded.getText().trim();
          if (!text) return;
          const now = Date.now();
          if (lastScanRef.current.code === text && now - lastScanRef.current.at < 2500) {
            return;
          }
          lastScanRef.current = { code: text, at: now };
          void scanCode(text);
          if (!keepScanningRef.current) {
            stopCamera();
          }
        });
        controlsRef.current = controls;
      } catch (err) {
        stopCamera();
        const msg = err instanceof Error ? err.message : "Could not start the camera.";
        setCameraError(
          `${msg} You can still scan with a USB/Bluetooth barcode scanner, type a UPC/SKU, or click "Scan photo".`,
        );
      } finally {
        setCameraStarting(false);
      }
    },
    [deviceId, scanCode, stopCamera],
  );

  async function handlePhotoScan(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    setCameraError("");
    setSearching(true);
    const objectUrl = URL.createObjectURL(file);
    try {
      const reader = new BrowserMultiFormatReader();
      const decoded = await reader.decodeFromImageUrl(objectUrl);
      const text = decoded.getText().trim();
      if (!text) {
        setError("No barcode or QR code was found in that photo. Try a closer, well-lit image.");
        setSearching(false);
        return;
      }
      await scanCode(text);
    } catch {
      setSearching(false);
      setError("Could not read a barcode from that photo. Make sure the bars are sharp and well-lit, or enter the digits manually.");
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function handleInvoicePdfSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size === 0 || file.size > 15 * 1024 * 1024) {
      setError(`"${file.name}" must be between 1 byte and 15 MB.`);
      return;
    }
    setInvoiceLoading(true);
    setInvoicePreview(null);
    setError("");
    setMessage("");
    try {
      const contentBase64 = await fileToBase64(file);
      const res = await apiRequest<InvoicePreviewResponse>("/inventory/import-invoice-preview", {
        token,
        method: "POST",
        body: {
          fileName: file.name,
          mimeType: inferMimeType(file),
          contentBase64,
        },
      });
      setInvoicePreview(res);
      setSelectedImportKeys(new Set(res.items.map((it) => it.key)));
      if (res.items.length === 0) {
        setError(`No product/barcode rows were found in "${file.name}". Try scanning it under Receipts & OCR with ChatGPT AI.`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setInvoiceLoading(false);
    }
  }

  async function handleCommitInvoiceImport() {
    if (!invoicePreview) return;
    const chosen = invoicePreview.items.filter((it) => selectedImportKeys.has(it.key));
    if (chosen.length === 0) return;
    const targetStore = selectedLocationId || importStoreId || locations[0]?.id || "";
    if (importReceive && !targetStore) {
      setError("Pick a store before receiving imported cases.");
      return;
    }
    setImportingProducts(true);
    setError("");
    setMessage("");
    try {
      const res = await apiRequest<{
        createdCount: number;
        updatedCount: number;
        receiptId: string | null;
        confirmed: boolean;
        products: Array<{ id: string; sku: string; upc: string | null; name: string }>;
      }>("/inventory/import-products", {
        token,
        method: "POST",
        body: {
          items: chosen.map((it) => ({
            sku: it.sku,
            upc: it.upc,
            name: it.name,
            baseUnit: "each",
            casePackSize: it.casePackSize,
            size: it.size,
            casePrice: it.casePrice,
            bottleCost: it.bottleCost,
            vendor: it.vendor,
            receiveCases: importReceive ? it.totalCases : null,
          })),
          locationId: importReceive ? targetStore : undefined,
          createReceipt: importReceive,
          confirmReceipt: importReceive && importConfirm,
        },
      });
      setInvoicePreview(null);
      setSelectedImportKeys(new Set());
      onChanged();
      const first = res.products[0];
      if (first) {
        await scanCode(first.upc || first.sku, { silentBeep: true });
      }
      setMessage(
        `Imported ${res.createdCount} new and updated ${res.updatedCount} existing product${res.createdCount + res.updatedCount === 1 ? "" : "s"}${
          res.receiptId ? (res.confirmed ? " and updated store stock." : " with a draft delivery.") : ". Ready to scan any barcode."
        }`,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setImportingProducts(false);
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim() || !newSku.trim()) return;
    setBusyAction(true);
    setError("");
    setMessage("");
    try {
      const created = await apiRequest<{ sku: string; upc: string | null; name: string }>("/products", {
        token,
        method: "POST",
        body: {
          sku: newSku.trim(),
          upc: newUpc.trim() || null,
          name: newName.trim(),
          baseUnit: newUnit.trim() || "each",
          casePackSize: Number(newCasePack) >= 1 ? Math.floor(Number(newCasePack)) : null,
        },
      });
      onChanged();
      await scanCode(created.upc || created.sku, { silentBeep: true });
      setMessage(`Added "${created.name}" to your product catalog.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!result?.product) return;
    setBusyAction(true);
    setError("");
    setMessage("");
    try {
      await apiRequest(`/products/${result.product.id}`, {
        token,
        method: "PATCH",
        body: {
          name: editName.trim(),
          upc: editUpc.trim() || null,
          casePackSize: Number(editCasePack) >= 1 ? Math.floor(Number(editCasePack)) : null,
        },
      });
      setEditing(false);
      onChanged();
      await scanCode(result.scannedCode, { silentBeep: true });
      setMessage("Product details updated.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyAction(false);
    }
  }

  const effectiveStoreId = selectedLocationId || actionStoreId || locations[0]?.id || "";
  const effectiveStore = locations.find((l) => l.id === effectiveStoreId) ?? null;
  const isExternalStore = effectiveStore?.inventoryAuthorityMode === "external_authority";

  async function handleQuickReceive(e: React.FormEvent) {
    e.preventDefault();
    if (!result?.product || !effectiveStoreId) return;
    setBusyAction(true);
    setError("");
    setMessage("");
    try {
      const refNum = receiveRef.trim() || `SCAN-${Date.now()}`;
      const line: { productId: string; receivedQuantity: string; receivedUnit: "case" | "each"; unitCost?: string } = {
        productId: result.product.id,
        receivedQuantity: receiveQty.trim(),
        receivedUnit: receiveUnit,
      };
      if (receiveCost.trim()) line.unitCost = receiveCost.trim();

      const rec = await apiRequest<{ id: string }>("/inventory/receipts", {
        token,
        method: "POST",
        body: { locationId: effectiveStoreId, referenceNumber: refNum, lines: [line] },
      });
      if (confirmNow) {
        await apiRequest(`/inventory/receipts/${rec.id}/confirm`, { token, method: "POST" });
      }
      setReceiveRef("");
      setReceiveCost("");
      onChanged();
      await scanCode(result.scannedCode, { silentBeep: true });
      setMessage(
        confirmNow
          ? `Received ${receiveQty} ${receiveUnit}${Number(receiveQty) === 1 ? "" : "s"} at ${effectiveStore?.code ?? "store"}. Stock updated.`
          : `Saved draft delivery ${refNum}. Confirm it under Deliveries when checked.`,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleQuickCount(e: React.FormEvent) {
    e.preventDefault();
    if (!result?.product || !effectiveStoreId) return;
    setBusyAction(true);
    setError("");
    setMessage("");
    try {
      await apiRequest("/inventory/counts", {
        token,
        method: "POST",
        body: {
          locationId: effectiveStoreId,
          productId: result.product.id,
          countedEaches: countEaches.trim(),
          reason: countReason.trim() || "Scanner shelf count",
        },
      });
      setCountEaches("");
      onChanged();
      await scanCode(result.scannedCode, { silentBeep: true });
      setMessage(`Shelf count saved for ${effectiveStore?.code ?? "store"}.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleQuickAdjust(e: React.FormEvent) {
    e.preventDefault();
    if (!result?.product || !effectiveStoreId) return;
    setBusyAction(true);
    setError("");
    setMessage("");
    try {
      await apiRequest("/inventory/adjustments", {
        token,
        method: "POST",
        body: {
          locationId: effectiveStoreId,
          productId: result.product.id,
          adjustmentType: adjType,
          quantityEaches: adjQty.trim(),
          ...(adjType === "transfer_out" && transferDestId ? { transferLocationId: transferDestId } : {}),
          reason: adjReason.trim() || "Scanner adjustment",
        },
      });
      onChanged();
      await scanCode(result.scannedCode, { silentBeep: true });
      setMessage(`Stock adjustment saved for ${effectiveStore?.code ?? "store"}.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyAction(false);
    }
  }

  const latestCost = result?.recentReceipts.find((r) => r.unitCost)?.unitCost ?? null;
  const anyReorder = Boolean(result?.balances.some((b) => b.shouldReorder));
  const customFieldEntries = result?.product?.customFields
    ? Object.entries(result.product.customFields).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
    : [];

  return (
    <div className="stack">
      <div className="card">
        <div className="row between" style={{ marginBottom: "0.85rem", alignItems: "flex-start" }}>
          <div>
            <h3 className="card-title" style={{ marginBottom: "0.2rem", display: "flex", alignItems: "center", gap: "0.45rem" }}>
              <ScanBarcode size={18} style={{ color: "var(--primary)" }} />
              <span>Barcode &amp; Product Scanner</span>
            </h3>
            <p className="card-sub">
              Use your phone/webcam camera, upload a barcode photo, or scan with a USB/Bluetooth handheld scanner into the box below.
            </p>
          </div>
          <div className="row">
            <button
              type="button"
              className={`btn btn-sm ${cameraActive ? "btn-danger" : "btn-primary"}`}
              onClick={() => (cameraActive ? stopCamera() : void startCamera())}
              disabled={cameraStarting}
            >
              {cameraActive ? <CameraOff /> : <Camera />}
              {cameraStarting ? "Starting..." : cameraActive ? "Stop camera" : "Start camera"}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => photoRef.current?.click()} disabled={searching}>
              <ImagePlus />
              Scan photo
            </button>
            <button type="button" className="btn btn-sm" onClick={() => invoicePdfRef.current?.click()} disabled={invoiceLoading || importingProducts}>
              <FileUp />
              {invoiceLoading ? "Reading PDF..." : "Import invoice PDF"}
            </button>
            <input
              ref={photoRef}
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: "none" }}
              onChange={(e) => void handlePhotoScan(e)}
            />
            <input
              ref={invoicePdfRef}
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: "none" }}
              onChange={(e) => void handleInvoicePdfSelected(e)}
            />
          </div>
        </div>

        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void scanCode(codeInput);
          }}
        >
          <div style={{ flex: "1 1 280px", position: "relative" }}>
            <input
              ref={inputRef}
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="Scan barcode, UPC, EAN, or type SKU and press Enter..."
              aria-label="Barcode, UPC, or SKU"
              autoComplete="off"
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={searching || !codeInput.trim()}>
            <Search />
            {searching ? "Looking up..." : "Look up"}
          </button>
        </form>

        {cameraActive && (
          <div style={{ marginTop: "1rem" }}>
            <div className="scanner-viewport">
              <video ref={videoRef} className="scanner-video" playsInline muted />
              <div className="scanner-overlay" aria-hidden="true">
                <div className="scanner-reticle">
                  <div className="scanner-line" />
                </div>
              </div>
            </div>
            <div className="row between" style={{ marginTop: "0.65rem" }}>
              <label className="checkbox-label small" style={{ fontWeight: 500 }}>
                <input
                  type="checkbox"
                  checked={keepScanning}
                  onChange={(e) => setKeepScanning(e.target.checked)}
                />
                <span>Keep camera open for multiple scans</span>
              </label>
              {devices.length > 1 && (
                <select
                  aria-label="Camera device"
                  value={deviceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setDeviceId(nextId);
                    void startCamera(nextId);
                  }}
                  style={{ width: "auto", minHeight: 32, padding: "0.25rem 2rem 0.25rem 0.6rem", fontSize: "0.8rem" }}
                >
                  {devices.map((d, idx) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}

        {cameraError && (
          <div role="alert" className="alert-banner warn" style={{ marginTop: "0.85rem", marginBottom: 0 }}>
            {cameraError}
          </div>
        )}

        {history.length > 0 && (
          <div className="scanner-chips" aria-label="Recent scans">
            <span className="small muted" style={{ fontWeight: 600 }}>Recent:</span>
            {history.map((h) => (
              <button
                key={h.code}
                type="button"
                className={`scanner-chip${h.found ? " found" : ""}`}
                onClick={() => void scanCode(h.code, { silentBeep: true })}
              >
                <span className="mono">{h.code}</span>
                {h.found && h.label !== h.code && <span className="muted">· {h.label}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      {message && <div role="status" className="alert-banner ok" style={{ marginBottom: 0 }}>{message}</div>}
      {error && <div role="alert" className="alert-banner error" style={{ marginBottom: 0 }}>{error}</div>}

      {invoiceLoading && (
        <div className="card flush">
          <div className="card-header">
            <span className="small muted">Extracting products and barcodes from invoice PDF...</span>
          </div>
          <TableSkeleton columns={8} rows={6} compact />
        </div>
      )}

      {invoicePreview && !invoiceLoading && invoicePreview.items.length > 0 && (
        <div className="card flush">
          <div className="card-header" style={{ alignItems: "flex-start" }}>
            <div>
              <h3 className="card-title">
                Invoice import preview ({invoicePreview.items.length} unique product{invoicePreview.items.length === 1 ? "" : "s"})
              </h3>
              <p className="card-sub">
                {invoicePreview.fileName} · {invoicePreview.pages} page{invoicePreview.pages === 1 ? "" : "s"} · {invoicePreview.rowCount} line{invoicePreview.rowCount === 1 ? "" : "s"} extracted
                {invoicePreview.vendor ? ` · ${invoicePreview.vendor}` : ""}
              </p>
            </div>
            <div className="row">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={importingProducts}
                onClick={() => {
                  setInvoicePreview(null);
                  setSelectedImportKeys(new Set());
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={importingProducts || selectedImportKeys.size === 0}
                onClick={() => void handleCommitInvoiceImport()}
              >
                <PackagePlus />
                {importingProducts
                  ? "Importing..."
                  : `Import ${selectedImportKeys.size} product${selectedImportKeys.size === 1 ? "" : "s"} to catalog`}
              </button>
            </div>
          </div>

          <div style={{ padding: "0.85rem 1.25rem", borderBottom: "1px solid var(--border)", background: "var(--surface-subtle)" }}>
            <div className="row" style={{ gap: "1.1rem", flexWrap: "wrap" }}>
              <label className="checkbox-label small" style={{ fontWeight: 500 }}>
                <input
                  type="checkbox"
                  checked={importReceive}
                  onChange={(e) => setImportReceive(e.target.checked)}
                />
                <span>Also receive delivered cases into store</span>
              </label>
              {importReceive && (
                <>
                  {!selectedLocationId && locations.length > 0 && (
                    <label className="row small" style={{ fontWeight: 600 }}>
                      <span>Store</span>
                      <select
                        value={importStoreId}
                        onChange={(e) => setImportStoreId(e.target.value)}
                        style={{ minHeight: 34, padding: "0.25rem 2rem 0.25rem 0.6rem" }}
                      >
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>{storeLabel(l)}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="checkbox-label small" style={{ fontWeight: 500 }}>
                    <input
                      type="checkbox"
                      checked={importConfirm}
                      onChange={(e) => setImportConfirm(e.target.checked)}
                    />
                    <span>Confirm stock immediately</span>
                  </label>
                </>
              )}
            </div>
          </div>

          <div className="table-wrap">
            <table className="ocr-table-compact">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all imported products"
                      checked={selectedImportKeys.size === invoicePreview.items.length}
                      onChange={(e) =>
                        setSelectedImportKeys(
                          e.target.checked ? new Set(invoicePreview.items.map((it) => it.key)) : new Set(),
                        )
                      }
                    />
                  </th>
                  <th>Status</th>
                  <th>SKU</th>
                  <th>UPC Barcode</th>
                  <th>Product Name</th>
                  <th>Size</th>
                  <th className="num">Pack</th>
                  <th className="num">Cases</th>
                  <th className="num">Case Price</th>
                  <th className="num">Bottle Cost</th>
                </tr>
              </thead>
              <tbody>
                {invoicePreview.items.map((it) => {
                  const checked = selectedImportKeys.has(it.key);
                  return (
                    <tr key={it.key}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${it.name}`}
                          checked={checked}
                          onChange={(e) =>
                            setSelectedImportKeys((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(it.key);
                              else next.delete(it.key);
                              return next;
                            })
                          }
                        />
                      </td>
                      <td>
                        <Badge tone={it.existingProductId ? "info" : "ok"}>
                          {it.existingProductId ? "Update" : "New"}
                        </Badge>
                      </td>
                      <td className="small mono">{it.sku}</td>
                      <td className="small mono">{it.upc || <span className="muted">—</span>}</td>
                      <td style={{ fontWeight: 600 }}>{it.name}</td>
                      <td className="small">{it.size || <span className="muted">—</span>}</td>
                      <td className="num">{it.casePackSize ?? "—"}</td>
                      <td className="num">{it.totalCases}</td>
                      <td className="num">{it.casePrice ? money(it.casePrice) : "—"}</td>
                      <td className="num">{it.bottleCost ? money(it.bottleCost) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {searching && (
        <div className="stack">
          <div className="card">
            <div className="stack" style={{ gap: "0.65rem" }}>
              <span className="skeleton" style={{ width: "42%", height: 22 }} />
              <span className="skeleton" style={{ width: "28%", height: 14 }} />
            </div>
          </div>
          <div className="card flush">
            <div className="card-header">
              <span className="skeleton" style={{ width: 160, height: 14 }} />
            </div>
            <TableSkeleton columns={6} rows={4} />
          </div>
        </div>
      )}

      {!searching && !result && (
        <div className="card">
          <Empty title="Ready to scan">
            <span>
              Scan any UPC, EAN, QR code, or SKU to view full product details, stock across every store, recent deliveries, and quick stock actions.
            </span>
          </Empty>
        </div>
      )}

      {!searching && result?.found && result.product && (
        <>
          <div className="card">
            <div className="row between" style={{ alignItems: "flex-start", gap: "1rem" }}>
              <div>
                <div className="row" style={{ gap: "0.45rem", marginBottom: "0.35rem" }}>
                  <Badge tone="ok">In catalog</Badge>
                  {anyReorder && <Badge tone="warn">Reorder needed</Badge>}
                  <span className="small muted">Scanned: <code className="mono">{result.scannedCode}</code></span>
                </div>
                <h2 className="page-title" style={{ fontSize: "1.45rem" }}>{result.product.name}</h2>
                <div className="scanner-product-meta">
                  <span>SKU: <code>{result.product.sku}</code></span>
                  <span>UPC: <code>{result.product.upc || "Not set"}</code></span>
                  <span>Unit: <strong>{result.product.baseUnit}</strong></span>
                  <span>Case pack: <strong>{result.product.casePackSize ? `${result.product.casePackSize} / case` : "Single"}</strong></span>
                </div>
                {customFieldEntries.length > 0 && (
                  <div className="row" style={{ marginTop: "0.55rem", gap: "0.4rem" }}>
                    {customFieldEntries.map(([k, v]) => (
                      <span key={k} className="badge">
                        {k}: {String(v)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setEditing((v) => !v)}>
                <Pencil />
                {editing ? "Close edit" : "Edit product"}
              </button>
            </div>

            <div className="kpi-grid" style={{ marginTop: "1rem", marginBottom: 0 }}>
              <div className="kpi-card">
                <div className="kpi-label">Total on hand</div>
                <div className="kpi-value">{Number(result.totalOnHandEaches).toLocaleString()}</div>
                <div className="kpi-meta">
                  {result.balances.length} store{result.balances.length === 1 ? "" : "s"} · {result.product.baseUnit}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Latest unit cost</div>
                <div className="kpi-value">{latestCost ? money(latestCost) : "—"}</div>
                <div className="kpi-meta">{latestCost ? "From most recent delivery" : "No cost recorded yet"}</div>
              </div>
              <div className={`kpi-card ${anyReorder ? "warn" : "ok"}`}>
                <div className="kpi-label">Stock status</div>
                <div className="kpi-value" style={{ fontSize: "1.35rem" }}>{anyReorder ? "Reorder" : "Healthy"}</div>
                <div className="kpi-meta">
                  {result.recentMovements.length > 0
                    ? `Last activity ${stockDate(result.recentMovements[0]!.occurredAtUtc)}`
                    : "No movements yet"}
                </div>
              </div>
            </div>

            {editing && (
              <form onSubmit={(e) => void handleSaveEdit(e)} className="inline-edit-box">
                <div className="form-grid">
                  <label>
                    Product name
                    <input value={editName} onChange={(e) => setEditName(e.target.value)} required />
                  </label>
                  <label>
                    UPC / Barcode
                    <input value={editUpc} onChange={(e) => setEditUpc(e.target.value)} placeholder="e.g. 012000001536" />
                  </label>
                  <label>
                    Case pack size
                    <input
                      inputMode="numeric"
                      value={editCasePack}
                      onChange={(e) => setEditCasePack(e.target.value)}
                      placeholder="Optional"
                    />
                  </label>
                  <div className="row" style={{ alignSelf: "end" }}>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={busyAction}>
                      {busyAction ? "Saving..." : "Save details"}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>

          <div className="card">
            <div className="row between" style={{ marginBottom: "0.85rem" }}>
              <div className="segmented" style={{ marginBottom: 0 }}>
                <button type="button" className={actionTab === "receive" ? "active" : ""} onClick={() => setActionTab("receive")}>
                  Receive stock
                </button>
                <button type="button" className={actionTab === "count" ? "active" : ""} onClick={() => setActionTab("count")}>
                  Shelf count
                </button>
                <button type="button" className={actionTab === "adjust" ? "active" : ""} onClick={() => setActionTab("adjust")}>
                  Adjust / transfer
                </button>
              </div>
              {!selectedLocationId && locations.length > 0 && (
                <label className="row small" style={{ fontWeight: 600 }}>
                  <span>Store</span>
                  <select value={effectiveStoreId} onChange={(e) => setActionStoreId(e.target.value)}>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>{storeLabel(l)}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {actionTab === "receive" && (
              <form onSubmit={(e) => void handleQuickReceive(e)} className="stack" style={{ gap: "0.75rem" }}>
                <div className="form-grid">
                  <label>
                    Quantity
                    <input inputMode="decimal" value={receiveQty} onChange={(e) => setReceiveQty(e.target.value)} required />
                  </label>
                  <label>
                    Unit
                    <select value={receiveUnit} onChange={(e) => setReceiveUnit(e.target.value as "case" | "each")}>
                      <option value="case">Case ({result.product.casePackSize ?? 1} / case)</option>
                      <option value="each">Each ({result.product.baseUnit})</option>
                    </select>
                  </label>
                  <label>
                    Unit cost ($)
                    <input inputMode="decimal" value={receiveCost} onChange={(e) => setReceiveCost(e.target.value)} placeholder="Optional" />
                  </label>
                  <label>
                    Receipt ref #
                    <input value={receiveRef} onChange={(e) => setReceiveRef(e.target.value)} placeholder="Auto-generated if empty" />
                  </label>
                </div>
                <div className="row between">
                  <label className="checkbox-label small" style={{ fontWeight: 500 }}>
                    <input type="checkbox" checked={confirmNow} onChange={(e) => setConfirmNow(e.target.checked)} />
                    <span>Confirm received immediately (updates stock now)</span>
                  </label>
                  <button type="submit" className="btn btn-primary" disabled={busyAction || !effectiveStoreId}>
                    {busyAction ? "Saving..." : confirmNow ? "Receive & update stock" : "Save draft delivery"}
                  </button>
                </div>
              </form>
            )}

            {actionTab === "count" && (
              <form onSubmit={(e) => void handleQuickCount(e)} className="form-grid">
                <label>
                  Counted units ({result.product.baseUnit})
                  <input
                    inputMode="decimal"
                    value={countEaches}
                    onChange={(e) => setCountEaches(e.target.value)}
                    placeholder="e.g. 24"
                    disabled={isExternalStore}
                    required
                  />
                </label>
                <label>
                  Note
                  <input value={countReason} onChange={(e) => setCountReason(e.target.value)} disabled={isExternalStore} />
                </label>
                <div style={{ alignSelf: "end" }}>
                  <button type="submit" className="btn btn-primary" disabled={busyAction || !effectiveStoreId || isExternalStore}>
                    {busyAction ? "Saving..." : "Save count"}
                  </button>
                </div>
                {isExternalStore && (
                  <p className="hint wide" style={{ margin: 0 }}>
                    This store uses external register inventory counts, so manual shelf counts are disabled.
                  </p>
                )}
              </form>
            )}

            {actionTab === "adjust" && (
              <form onSubmit={(e) => void handleQuickAdjust(e)} className="form-grid">
                <label>
                  Adjustment type
                  <select
                    value={adjType}
                    onChange={(e) => setAdjType(e.target.value as typeof adjType)}
                    disabled={isExternalStore}
                  >
                    <option value="shrinkage_damage">Damaged or lost</option>
                    <option value="transfer_out">Move to another store</option>
                    <option value="compensating_correction">Fix an earlier mistake</option>
                  </select>
                </label>
                <label>
                  Units ({result.product.baseUnit})
                  <input
                    inputMode="decimal"
                    value={adjQty}
                    onChange={(e) => setAdjQty(e.target.value)}
                    disabled={isExternalStore}
                    required
                  />
                </label>
                {adjType === "transfer_out" && (
                  <label>
                    Destination store
                    <select
                      value={transferDestId}
                      onChange={(e) => setTransferDestId(e.target.value)}
                      disabled={isExternalStore || locations.filter((l) => l.id !== effectiveStoreId).length === 0}
                    >
                      {locations.filter((l) => l.id !== effectiveStoreId).length === 0 ? (
                        <option value="">No other store available</option>
                      ) : (
                        locations
                          .filter((l) => l.id !== effectiveStoreId)
                          .map((l) => (
                            <option key={l.id} value={l.id}>{storeLabel(l)}</option>
                          ))
                      )}
                    </select>
                  </label>
                )}
                <label>
                  Reason
                  <input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} disabled={isExternalStore} required />
                </label>
                <div style={{ alignSelf: "end" }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={
                      busyAction ||
                      !effectiveStoreId ||
                      isExternalStore ||
                      (adjType === "transfer_out" && locations.filter((l) => l.id !== effectiveStoreId).length === 0)
                    }
                  >
                    {busyAction ? "Saving..." : "Save adjustment"}
                  </button>
                </div>
                {isExternalStore && (
                  <p className="hint wide" style={{ margin: 0 }}>
                    This store uses external register inventory counts, so manual adjustments are disabled.
                  </p>
                )}
              </form>
            )}
          </div>

          <div className="card flush">
            <div className="card-header">
              <h3 className="card-title">Stock by store</h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Store</th>
                    <th className="num">On hand</th>
                    <th>Status</th>
                    <th>Last received</th>
                    <th>Last sold</th>
                    <th>Last counted</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {result.balances.map((b) => (
                    <tr key={b.locationId}>
                      <td>
                        <span className="store-tag">{b.locationCode}</span>{" "}
                        <span className="small muted">{b.locationName}</span>
                      </td>
                      <td className="num" style={{ fontWeight: 700 }}>{Number(b.onHandEaches).toLocaleString()}</td>
                      <td>
                        {b.shouldReorder ? (
                          <Badge tone="warn">Reorder {Number(b.suggestedOrderEaches).toLocaleString()}</Badge>
                        ) : (
                          <Badge tone="ok">In stock</Badge>
                        )}
                      </td>
                      <td className="small">{stockDate(b.lastReceivedUtc) || <span className="muted">None</span>}</td>
                      <td className="small">{stockDate(b.lastSoldUtc) || <span className="muted">None</span>}</td>
                      <td className="small">{stockDate(b.lastCountedUtc) || <span className="muted">None</span>}</td>
                      <td className="small muted">{b.authoritativeSource === "businessos_ledger" ? "Ledger" : b.authoritativeSource}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="two-col-grid">
            <div className="card flush">
              <div className="card-header">
                <h3 className="card-title">Recent activity</h3>
              </div>
              {result.recentMovements.length === 0 ? (
                <Empty title="No movements yet" />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>When</th>
                        <th>Store</th>
                        <th>Type</th>
                        <th className="num">Change</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.recentMovements.map((m) => {
                        const delta = Number(m.quantityDeltaEaches);
                        return (
                          <tr key={m.id}>
                            <td className="small">{dateTime(m.occurredAtUtc)}</td>
                            <td><span className="store-tag">{m.location.code}</span></td>
                            <td className="small">{MOVEMENT_LABEL[m.movementType] ?? m.movementType.replace(/_/g, " ")}</td>
                            <td className="num" style={{ fontWeight: 600, color: delta < 0 ? "var(--danger-text)" : undefined }}>
                              {delta > 0 ? `+${delta.toLocaleString()}` : delta.toLocaleString()}
                            </td>
                            <td className="small muted">{m.note ?? ""}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="card flush">
              <div className="card-header">
                <h3 className="card-title">Recent deliveries &amp; cost</h3>
              </div>
              {result.recentReceipts.length === 0 ? (
                <Empty title="No deliveries recorded yet" />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Store</th>
                        <th>Ref #</th>
                        <th className="num">Qty</th>
                        <th className="num">Unit cost</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.recentReceipts.map((r) => (
                        <tr key={r.id}>
                          <td className="small">{stockDate(r.createdAt)}</td>
                          <td><span className="store-tag">{r.location.code}</span></td>
                          <td className="small mono">{r.referenceNumber}</td>
                          <td className="num">{Number(r.receivedQuantity).toLocaleString()} {r.receivedUnit}</td>
                          <td className="num">{r.unitCost ? money(r.unitCost) : "—"}</td>
                          <td>
                            <Badge tone={r.status === "confirmed" ? "ok" : "warn"}>
                              {r.status === "confirmed" ? "Confirmed" : r.status}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {!searching && result && !result.found && (
        <div className="card stack">
          <div className="alert-banner warn" style={{ marginBottom: 0 }}>
            <PackagePlus />
            <div>
              <strong>Barcode <code>{result.scannedCode}</code> is not in your BusinessOS catalog yet.</strong>
              <div className="small">Add it below so future scans pull up its stock and history instantly.</div>
            </div>
          </div>

          {result.externalSuggestion && (
            <div className="scanner-external-preview">
              {result.externalSuggestion.imageUrl && (
                <img src={result.externalSuggestion.imageUrl} alt={result.externalSuggestion.name} />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row" style={{ gap: "0.4rem", marginBottom: "0.2rem" }}>
                  <Badge tone="info">
                    <Sparkles size={12} /> {result.externalSuggestion.source}
                  </Badge>
                  {result.externalSuggestion.category && <span className="small muted">{result.externalSuggestion.category}</span>}
                </div>
                <strong>{result.externalSuggestion.name}</strong>
                <div className="small muted">
                  {[result.externalSuggestion.brand, result.externalSuggestion.quantity].filter(Boolean).join(" · ") || "Suggested details pre-filled below"}
                </div>
              </div>
            </div>
          )}

          <form onSubmit={(e) => void handleCreateProduct(e)} className="stack" style={{ gap: "0.85rem" }}>
            <div className="form-grid">
              <label>
                Product name
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Pepsi 20oz Bottle"
                  required
                />
              </label>
              <label>
                UPC / Barcode
                <input value={newUpc} onChange={(e) => setNewUpc(e.target.value)} placeholder="Barcode digits" />
              </label>
              <label>
                SKU
                <input value={newSku} onChange={(e) => setNewSku(e.target.value)} required />
              </label>
              <label>
                Base unit
                <input value={newUnit} onChange={(e) => setNewUnit(e.target.value)} placeholder="each" />
              </label>
              <label>
                Case pack size
                <input
                  inputMode="numeric"
                  value={newCasePack}
                  onChange={(e) => setNewCasePack(e.target.value)}
                  placeholder="Optional (e.g. 24)"
                />
              </label>
            </div>
            <div className="row">
              <button type="submit" className="btn btn-primary" disabled={busyAction || !newName.trim() || !newSku.trim()}>
                <PackagePlus />
                {busyAction ? "Adding..." : "Add product to catalog"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
