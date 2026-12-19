import { useCallback, useEffect, useRef, useState } from "react";
import { ScanBarcode } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { InlineConfigRequestWidget, useModuleMetadata } from "../components/MetadataRenderer.tsx";
import { Badge, Empty, TableSkeleton, dateTime, storeLabel } from "../components/ui.tsx";
import { PdfDropSave } from "../components/PdfDropSave.tsx";
import { ProductScannerPanel } from "./ProductScannerPanel.tsx";
import { ReceivingView } from "./ReceivingView.tsx";

interface BalanceRow {
  locationId: string;
  locationCode: string;
  authoritativeSource: string;
  freshnessUtc: string | null;
  productId: string;
  sku: string;
  productName: string;
  onHandEaches: string;
  shouldReorder: boolean;
  suggestedOrderEaches: string;
  lastReceivedUtc?: string | null;
  lastSoldUtc?: string | null;
  lastCountedUtc?: string | null;
}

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

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  upc: string | null;
  casePackSize: number | null;
  customFields?: Record<string, unknown>;
}

interface ImportBatchRow {
  id: string;
  fileName: string;
  sourceType: string;
  status: string;
  committedAt: string | null;
  summary: { matchedCount?: number; unmatchedCount?: number; unmatchedSkus?: string[] };
  location: { code: string };
}

interface MovementRow {
  id: string;
  movementType: string;
  quantityDeltaEaches: string;
  note: string | null;
  occurredAtUtc: string;
  location: { code: string };
  product: { sku: string; name: string };
}

function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

function parseSimplePosCsv(raw: string) {
  const lines = raw.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i]!);
    const pick = (...names: string[]) => {
      for (const n of names) {
        const idx = headers.indexOf(n);
        if (idx >= 0 && cols[idx]) return cols[idx]!;
      }
      return "";
    };
    const txType = pick("transactiontype", "type").toLowerCase();
    rows.push({
      providerTransactionId: pick("providertransactionid", "transactionid", "txid") || `POS-${i}`,
      lineId: pick("lineid", "line") || String(i),
      skuOrUpc: pick("skuorupc", "sku", "upc") || `SKU-${i}`,
      quantity: pick("quantity", "qty") || "1.0000",
      transactionType: (txType === "return" || txType === "void" ? txType : "sale") as "sale" | "return" | "void",
      eventTimeUtc: pick("eventtimeutc", "timestamp") || new Date().toISOString(),
    });
  }
  return rows;
}

export function InventoryView({
  token,
  locations,
  selectedLocationId,
  selectedRecordId,
}: {
  token: string;
  locations: Array<{ id: string; code: string; name: string; inventoryAuthorityMode: string }>;
  selectedLocationId: string;
  selectedRecordId?: string;
}) {
  const [subTab, setSubTab] = useState<"stock" | "scanner" | "receiving" | "adjust" | "pos">("stock");
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [imports, setImports] = useState<ImportBatchRow[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(15);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [showManual, setShowManual] = useState(false);
  const [productId, setProductId] = useState("");
  const [casesQty, setCasesQty] = useState("10");
  const [refNum, setRefNum] = useState("");

  // Product edit state
  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const [editProdName, setEditProdName] = useState("");
  const [editCasePack, setEditCasePack] = useState("");

  // Physical count & adjustment state
  const [countEaches, setCountEaches] = useState("100");
  const [countReason, setCountReason] = useState("Cycle count");
  const [adjType, setAdjType] = useState<"shrinkage_damage" | "transfer_out" | "compensating_correction">("shrinkage_damage");
  const [adjQty, setAdjQty] = useState("2");
  const [transferDestId, setTransferDestId] = useState("");
  const [adjReason, setAdjReason] = useState("Damaged units recorded");

  // POS preview state
  const [previewResult, setPreviewResult] = useState<{ batchId: string; matchedCount: number; unmatchedSkus: string[] } | null>(null);

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const { tableColumns } = useModuleMetadata(
    token,
    "inventory_product",
    selectedLocationId || undefined,
  );

  const movementsReqId = useRef(0);
  const prevLocForHistory = useRef(selectedLocationId);

  const loadMovements = useCallback(
    async (page: number, pageSize: number) => {
      const reqId = ++movementsReqId.current;
      setHistoryLoading(true);
      try {
        const params = new URLSearchParams();
        if (selectedLocationId) params.set("locationId", selectedLocationId);
        params.set("page", String(page));
        params.set("pageSize", String(pageSize));
        const res = await apiRequest<{ items: MovementRow[]; total: number; page: number; pageSize: number }>(
          `/inventory/movements?${params.toString()}`,
          { token },
        );
        if (reqId !== movementsReqId.current) return;
        setMovements(res.items);
        setHistoryTotal(res.total);
      } catch (err) {
        if (reqId !== movementsReqId.current) return;
        setError(errorText(err));
      } finally {
        if (reqId === movementsReqId.current) setHistoryLoading(false);
      }
    },
    [token, selectedLocationId],
  );

  const load = useCallback(async () => {
    try {
      const qs = selectedLocationId ? `?locationId=${encodeURIComponent(selectedLocationId)}` : "";
      const [bal, prods, imps] = await Promise.all([
        apiRequest<BalanceRow[]>(`/inventory/balances${qs}`, { token }),
        apiRequest<ProductRow[]>("/products", { token }),
        apiRequest<ImportBatchRow[]>(`/inventory/imports${qs}`, { token }).catch(() => []),
      ]);
      setBalances(bal);
      setProducts(prods);
      setImports(imps);
      setProductId((cur) => (cur && prods.some((p) => p.id === cur) ? cur : (prods[0]?.id ?? "")));
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [token, selectedLocationId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (prevLocForHistory.current !== selectedLocationId) {
      prevLocForHistory.current = selectedLocationId;
      if (historyPage !== 1) {
        setHistoryPage(1);
        return;
      }
    }
    void loadMovements(historyPage, historyPageSize);
  }, [loadMovements, selectedLocationId, historyPage, historyPageSize]);

  const sourceLocId = selectedLocationId || locations[0]?.id || "";
  const transferTargets = locations.filter((l) => l.id !== sourceLocId);

  useEffect(() => {
    setTransferDestId((cur) => {
      if (cur && cur !== sourceLocId && locations.some((l) => l.id === cur)) return cur;
      return locations.find((l) => l.id !== sourceLocId)?.id ?? "";
    });
  }, [locations, sourceLocId]);

  async function handleReceiveDraft(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const locId = selectedLocationId || locations[0]?.id;
    if (!locId || !productId) return;
    try {
      await apiRequest<{ id: string }>("/inventory/receipts", {
        token,
        method: "POST",
        body: {
          locationId: locId,
          referenceNumber: refNum || `RCV-${Date.now()}`,
          lines: [{ productId, receivedQuantity: casesQty, receivedUnit: "case" }],
        },
      });
      setRefNum("");
      setShowManual(false);
      setMessage("Delivery saved. Confirm it under Deliveries when the goods are checked.");
      setSubTab("receiving");
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function saveProductEdit(id: string) {
    setError("");
    try {
      await apiRequest(`/products/${id}`, {
        token,
        method: "PATCH",
        body: {
          name: editProdName,
          casePackSize: Number(editCasePack) > 0 ? Number(editCasePack) : null,
        },
      });
      setEditingProdId(null);
      setMessage("Product saved.");
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function submitPhysicalCount(e: React.FormEvent) {
    e.preventDefault();
    const locId = selectedLocationId || locations[0]?.id;
    if (!locId || !productId) return;
    setError("");
    try {
      await apiRequest("/inventory/counts", {
        token,
        method: "POST",
        body: { locationId: locId, productId, countedEaches: countEaches, reason: countReason },
      });
      setMessage("Count saved. On hand now matches the count.");
      await Promise.all([load(), loadMovements(1, historyPageSize)]);
      setHistoryPage(1);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function submitAdjustment(e: React.FormEvent) {
    e.preventDefault();
    const locId = selectedLocationId || locations[0]?.id;
    if (!locId || !productId) return;
    setError("");
    try {
      await apiRequest("/inventory/adjustments", {
        token,
        method: "POST",
        body: {
          locationId: locId,
          productId,
          adjustmentType: adjType,
          quantityEaches: adjQty,
          ...(adjType === "transfer_out" && transferDestId ? { transferLocationId: transferDestId } : {}),
          reason: adjReason,
        },
      });
      setMessage("Change saved.");
      await Promise.all([load(), loadMovements(1, historyPageSize)]);
      setHistoryPage(1);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function handlePosFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const locId = selectedLocationId || locations[0]?.id;
    if (!file || !locId) return;
    setError("");
    try {
      const text = await file.text();
      const rows = parseSimplePosCsv(text);
      if (rows.length === 0) throw new Error("No sales rows were found in this file. Export it from the register as CSV.");
      const res = await apiRequest<{ batchId: string; summary: { matchedCount: number; unmatchedSkus: string[] } }>(
        "/inventory/imports/preview",
        {
          token,
          method: "POST",
          body: { locationId: locId, sourceType: "csv", fileName: file.name, rows },
        },
      );
      setPreviewResult({
        batchId: res.batchId,
        matchedCount: res.summary.matchedCount,
        unmatchedSkus: res.summary.unmatchedSkus,
      });
      setMessage(`${file.name} read: ${res.summary.matchedCount} row${res.summary.matchedCount === 1 ? "" : "s"} matched a product. Check below, then add it to stock.`);
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function commitPosImport() {
    if (!previewResult) return;
    setError("");
    try {
      const res = await apiRequest<{ postedMovements: number; skippedDuplicates: number }>(
        `/inventory/imports/${previewResult.batchId}/commit`,
        { token, method: "POST" },
      );
      setPreviewResult(null);
      setMessage(`Register import added to stock: ${res.postedMovements} change${res.postedMovements === 1 ? "" : "s"}${res.skippedDuplicates > 0 ? `, ${res.skippedDuplicates} already imported before and skipped` : ""}.`);
      await Promise.all([load(), loadMovements(1, historyPageSize)]);
      setHistoryPage(1);
    } catch (err) {
      setError(errorText(err));
    }
  }

  const lastCommitted = imports.find((i) => i.status === "committed");

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Inventory</h1>
          <p className="page-subtitle">
            Stock on hand at each store, with the dates it was last received, sold and counted.
            {lastCommitted?.committedAt && ` Last register import: ${dateTime(lastCommitted.committedAt)}.`}
          </p>
        </div>
        <div className="page-actions">
          <InlineConfigRequestWidget token={token} moduleKey="inventory_product" />
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setSubTab("scanner")}>
            <ScanBarcode />
            Scan barcode
          </button>
        </div>
      </div>

      <div className="segmented">
        <button type="button" className={subTab === "stock" ? "active" : ""} onClick={() => setSubTab("stock")}>Stock</button>
        <button type="button" className={subTab === "scanner" ? "active" : ""} onClick={() => setSubTab("scanner")}>Barcode scanner</button>
        <button type="button" className={subTab === "receiving" ? "active" : ""} onClick={() => setSubTab("receiving")}>Deliveries</button>
        <button type="button" className={subTab === "adjust" ? "active" : ""} onClick={() => setSubTab("adjust")}>Counts and changes</button>
        <button type="button" className={subTab === "pos" ? "active" : ""} onClick={() => setSubTab("pos")}>Register import</button>
      </div>

      {message && <div className="alert-banner ok">{message}</div>}
      {error && <div role="alert" className="alert-banner error">{error}</div>}

      {subTab === "stock" && (
        <>
          <div className="card">
            <PdfDropSave
              token={token}
              targetHint="inventory"
              locationId={selectedLocationId || locations[0]?.id}
              title="Upload a stock invoice or delivery slip"
              subtitle="A PDF, a scan, or a phone photo. BusinessOS reads the products and cases and puts them in Inbox to check."
              onCompleted={(res) => {
                setMessage(res.summaryMessage);
                void load();
              }}
            />
            <div style={{ marginTop: "0.25rem" }}>
              <button type="button" className="btn btn-sm" onClick={() => setShowManual((v) => !v)}>
                {showManual ? "Close" : "Enter a delivery by hand"}
              </button>
            </div>
            {showManual && (
              <form onSubmit={handleReceiveDraft} className="inline-edit-box">
                <div className="form-grid">
                  <label>
                    Product
                    <select value={productId} onChange={(e) => setProductId(e.target.value)} required>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.casePackSize ?? 1}/case)</option>
                      ))}
                    </select>
                  </label>
                  <label>Cases<input value={casesQty} onChange={(e) => setCasesQty(e.target.value)} required /></label>
                  <label>Receipt number<input value={refNum} onChange={(e) => setRefNum(e.target.value)} placeholder="Optional" /></label>
                  <button type="submit" className="btn btn-primary">Save delivery</button>
                </div>
              </form>
            )}
          </div>

          <div className="card flush">
            <div className="card-header">
              <h3 className="card-title">Stock on hand ({balances.length})</h3>
            </div>
            {loading && balances.length === 0 ? (
              <TableSkeleton columns={8 + tableColumns.length} rows={6} />
            ) : balances.length === 0 ? (
              <Empty title="No stock balances yet" />
            ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>Product</th>
                    <th className="num">On hand</th>
                    <th>Last received</th>
                    <th>Last sold</th>
                    <th>Last counted</th>
                    <th>Status</th>
                    {tableColumns.map((col) => <th key={col}>{col}</th>)}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {balances.map((b) => {
                    const prod = products.find((p) => p.id === b.productId);
                    return (
                      <tr
                        key={`${b.locationId}-${b.productId}`}
                        style={{
                          background:
                            selectedRecordId === b.productId || selectedRecordId === `${b.locationId}:${b.sku}`
                              ? "var(--primary-soft)"
                              : undefined,
                        }}
                      >
                        <td><span className="store-tag">{b.locationCode}</span></td>
                        <td>
                          <div style={{ fontWeight: 550 }}>{b.productName}</div>
                          <div className="small muted">SKU {b.sku}{b.authoritativeSource === "businessos_ledger" ? "" : ", count from the register"}</div>
                          {editingProdId === b.productId && (
                            <div className="inline-edit-box">
                              <div className="form-grid">
                                <label>Name<input value={editProdName} onChange={(e) => setEditProdName(e.target.value)} /></label>
                                <label>Case Pack<input value={editCasePack} onChange={(e) => setEditCasePack(e.target.value)} /></label>
                              </div>
                              <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.5rem" }}>
                                <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveProductEdit(b.productId)}>Save</button>
                                <button type="button" className="btn btn-sm" onClick={() => setEditingProdId(null)}>Cancel</button>
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="num" style={{ fontWeight: 600 }}>{Number(b.onHandEaches).toLocaleString()}</td>
                        <td className="small">{stockDate(b.lastReceivedUtc) || <span className="muted">None</span>}</td>
                        <td className="small">{stockDate(b.lastSoldUtc) || <span className="muted">None</span>}</td>
                        <td className="small">{stockDate(b.lastCountedUtc) || <span className="muted">None</span>}</td>
                        <td>{b.shouldReorder ? <span className="badge warn">Reorder {Number(b.suggestedOrderEaches).toLocaleString()}</span> : <span className="badge ok">In stock</span>}</td>
                        {tableColumns.map((col) => <td key={col}>{String(prod?.customFields?.[col] ?? "")}</td>)}
                        <td className="table-actions">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setEditingProdId(b.productId);
                              setEditProdName(prod?.name ?? b.productName);
                              setEditCasePack(String(prod?.casePackSize ?? 24));
                            }}
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}
          </div>
        </>
      )}

      {subTab === "scanner" && (
        <ProductScannerPanel
          token={token}
          locations={locations}
          selectedLocationId={selectedLocationId}
          onChanged={() => {
            void load();
            void loadMovements(1, historyPageSize);
          }}
        />
      )}

      {subTab === "receiving" && (
        <ReceivingView
          token={token}
          selectedLocationId={selectedLocationId}
          onConfirmed={() => {
            void load();
            void loadMovements(1, historyPageSize);
          }}
        />
      )}

      {subTab === "adjust" && (
        <div style={{ display: "grid", gap: "1rem" }}>
          <div className="two-col-grid">
            <div className="card">
              <h3 className="card-title">Count on the shelf</h3>
              <p className="card-sub" style={{ marginBottom: "0.75rem" }}>
                Enter what you counted. On hand is set to the count and the difference is kept in the history.
              </p>
              <form onSubmit={submitPhysicalCount} className="form-grid">
                <label>
                  Product
                  <select value={productId} onChange={(e) => setProductId(e.target.value)}>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Units counted
                  <input inputMode="numeric" value={countEaches} onChange={(e) => setCountEaches(e.target.value)} required />
                </label>
                <label>
                  Note
                  <input value={countReason} onChange={(e) => setCountReason(e.target.value)} />
                </label>
                <div style={{ alignSelf: "end" }}>
                  <button type="submit" className="btn btn-primary">
                    Save count
                  </button>
                </div>
              </form>
            </div>

            <div className="card">
              <h3 className="card-title">Damage, loss, or move to another store</h3>
              <p className="card-sub" style={{ marginBottom: "0.75rem" }}>
                Takes units out of stock at this store. A move adds them at the other store.
              </p>
              <form onSubmit={submitAdjustment} className="form-grid">
                <label>
                  What happened
                  <select value={adjType} onChange={(e) => setAdjType(e.target.value as typeof adjType)}>
                    <option value="shrinkage_damage">Damaged or lost</option>
                    <option value="transfer_out">Moved to another store</option>
                    <option value="compensating_correction">Fix an earlier mistake</option>
                  </select>
                </label>
                <label>
                  Product
                  <select value={productId} onChange={(e) => setProductId(e.target.value)}>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Units
                  <input inputMode="numeric" value={adjQty} onChange={(e) => setAdjQty(e.target.value)} required />
                </label>
                {adjType === "transfer_out" && (
                  <label>
                    To store
                    <select value={transferDestId} onChange={(e) => setTransferDestId(e.target.value)} disabled={transferTargets.length === 0}>
                      {transferTargets.length === 0 ? (
                        <option value="">No other store available</option>
                      ) : (
                        transferTargets.map((l) => (
                          <option key={l.id} value={l.id}>
                            {storeLabel(l)}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                )}
                <label>
                  Note
                  <input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} required />
                </label>
                <div style={{ alignSelf: "end" }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={adjType === "transfer_out" && transferTargets.length === 0}
                  >
                    Save change
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
              <div>
                <h3 className="card-title">Stock history</h3>
                {historyTotal > 0 && (
                  <p className="card-sub">
                    Showing {Math.min((historyPage - 1) * historyPageSize + 1, historyTotal)}–
                    {Math.min(historyPage * historyPageSize, historyTotal)} of {historyTotal.toLocaleString()}
                  </p>
                )}
              </div>
              <label className="row small" style={{ fontWeight: 500, gap: "0.45rem" }}>
                <span>Rows</span>
                <select
                  aria-label="Stock history rows per page"
                  value={historyPageSize}
                  onChange={(e) => {
                    setHistoryPageSize(Number(e.target.value));
                    setHistoryPage(1);
                  }}
                  style={{ width: "auto", minWidth: 72 }}
                >
                  <option value={10}>10</option>
                  <option value={15}>15</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                </select>
              </label>
            </div>
            {(loading || historyLoading) && movements.length === 0 ? (
              <TableSkeleton columns={6} rows={5} />
            ) : movements.length === 0 ? (
              <Empty title="No changes yet" />
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>When</th>
                        <th>Store</th>
                        <th>Product</th>
                        <th>What</th>
                        <th className="num">Units</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movements.map((m) => {
                        const delta = Number(m.quantityDeltaEaches);
                        return (
                          <tr key={m.id}>
                            <td className="small">{dateTime(m.occurredAtUtc)}</td>
                            <td>
                              <span className="store-tag">{m.location.code}</span>
                            </td>
                            <td>{m.product.name}</td>
                            <td>{MOVEMENT_LABEL[m.movementType] ?? m.movementType.replace(/_/g, " ")}</td>
                            <td className="num" style={{ fontWeight: 600, color: delta < 0 ? "var(--danger-text)" : undefined }}>
                              {delta > 0 ? `+${delta.toLocaleString()}` : delta.toLocaleString()}
                            </td>
                            <td className="muted">{m.note ?? ""}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {historyTotal > historyPageSize && (
                  <div
                    className="row between"
                    style={{
                      padding: "0.75rem 1.25rem",
                      borderTop: "1px solid var(--border)",
                      flexWrap: "wrap",
                      gap: "0.5rem",
                    }}
                  >
                    <span className="small muted">
                      Page {historyPage} of {Math.max(1, Math.ceil(historyTotal / historyPageSize))}
                    </span>
                    <div className="row" style={{ gap: "0.4rem" }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={historyPage <= 1 || historyLoading}
                        onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={historyPage >= Math.ceil(historyTotal / historyPageSize) || historyLoading}
                        onClick={() => setHistoryPage((p) => p + 1)}
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {subTab === "pos" && (
        <div style={{ display: "grid", gap: "1rem" }}>
          <div className="card">
            <h3 className="card-title">Import sales from the register</h3>
            <p className="card-sub" style={{ marginBottom: "0.85rem" }}>
              Export the sales from the register as a CSV file and choose it here. You see what matched before anything changes. Importing
              the same sales twice does not count them twice.
            </p>
            <label className="btn btn-primary btn-sm" style={{ flexDirection: "row", color: "#ffffff", cursor: "pointer", width: "fit-content" }}>
              <span>Choose the register file</span>
              <input type="file" accept=".csv,.txt" onChange={handlePosFile} style={{ display: "none" }} />
            </label>

            {previewResult && (
              <div className="inline-edit-box" style={{ marginTop: "0.85rem" }}>
                <div>
                  <strong>{previewResult.matchedCount}</strong> row{previewResult.matchedCount === 1 ? "" : "s"} matched a product.
                </div>
                {previewResult.unmatchedSkus.length > 0 && (
                  <div className="small" style={{ marginTop: "0.35rem" }}>
                    Not found, so left out: {previewResult.unmatchedSkus.join(", ")}. Add these products first if they should count.
                  </div>
                )}
                <div className="row" style={{ marginTop: "0.6rem" }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void commitPosImport()}>
                    Add to stock
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPreviewResult(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="card flush">
            <div className="card-header">
              <h3 className="card-title">Past imports</h3>
            </div>
            {loading && imports.length === 0 ? (
              <TableSkeleton columns={6} rows={4} />
            ) : imports.length === 0 ? (
              <Empty title="No imports yet" />
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>Store</th>
                      <th className="num">Matched</th>
                      <th className="num">Not found</th>
                      <th>Status</th>
                      <th>Added to stock</th>
                    </tr>
                  </thead>
                  <tbody>
                    {imports.map((imp) => (
                      <tr key={imp.id}>
                        <td style={{ fontWeight: 550 }}>{imp.fileName}</td>
                        <td>
                          <span className="store-tag">{imp.location.code}</span>
                        </td>
                        <td className="num">{imp.summary?.matchedCount ?? 0}</td>
                        <td className="num">{imp.summary?.unmatchedCount ?? 0}</td>
                        <td>
                          <Badge tone={imp.status === "committed" ? "ok" : imp.status === "failed" ? "alert" : "warn"}>
                            {imp.status === "committed" ? "Added" : imp.status === "failed" ? "Failed" : "Not added yet"}
                          </Badge>
                        </td>
                        <td className="small">{imp.committedAt ? dateTime(imp.committedAt) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
