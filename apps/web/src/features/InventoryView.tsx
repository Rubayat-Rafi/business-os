import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api.ts";
import { ConfiguredCustomFieldSections, InlineConfigRequestWidget, useModuleMetadata } from "../components/MetadataRenderer.tsx";
import { PdfDropSave } from "../components/PdfDropSave.tsx";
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

function parseSimplePosCsv(raw: string) {
  const lines = raw.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(",").map((h) => h.trim().toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i]!.split(",").map((c) => c.trim());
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
  const [subTab, setSubTab] = useState<"stock" | "receiving" | "adjust" | "pos">("stock");
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [imports, setImports] = useState<ImportBatchRow[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);

  const [showManual, setShowManual] = useState(false);
  const [productId, setProductId] = useState("");
  const [casesQty, setCasesQty] = useState("10");
  const [refNum, setRefNum] = useState("");
  const [newProdCustom, setNewProdCustom] = useState<Record<string, unknown>>({});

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

  const { fields: customFields, sections: formSections, tableColumns } = useModuleMetadata(
    token,
    "inventory_product",
    selectedLocationId || undefined,
  );

  const load = useCallback(async () => {
    try {
      const qs = selectedLocationId ? `?locationId=${encodeURIComponent(selectedLocationId)}` : "";
      const [bal, prods, imps, moves] = await Promise.all([
        apiRequest<BalanceRow[]>(`/inventory/balances${qs}`, { token }),
        apiRequest<ProductRow[]>("/products", { token }),
        apiRequest<ImportBatchRow[]>(`/inventory/imports${qs}`, { token }).catch(() => []),
        apiRequest<MovementRow[]>(`/inventory/movements${qs}`, { token }).catch(() => []),
      ]);
      setBalances(bal);
      setProducts(prods);
      setImports(imps);
      setMovements(moves);
      if (prods[0] && !productId) setProductId(prods[0].id);
      if (locations[1] && !transferDestId) setTransferDestId(locations[1].id);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [token, selectedLocationId, productId, locations, transferDestId]);

  useEffect(() => {
    void load();
  }, [load]);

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
      setMessage("Draft receipt queued in Awaiting Physical Receiving.");
      setSubTab("receiving");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setMessage("Product updated.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setMessage("Physical count recorded and variance reconciled.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setMessage("Stock adjustment saved to ledger.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      if (rows.length === 0) throw new Error("No POS transaction rows found in file.");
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
      setMessage(`Previewed ${file.name}: ${res.summary.matchedCount} matched row(s).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setMessage(`Committed POS import (${res.postedMovements} movement(s) posted, ${res.skippedDuplicates} duplicates skipped).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
            {lastCommitted?.committedAt && ` Last register import: ${new Date(lastCommitted.committedAt).toLocaleString()}.`}
          </p>
        </div>
        <InlineConfigRequestWidget token={token} moduleKey="inventory_product" />
      </div>

      <div className="segmented">
        <button type="button" className={subTab === "stock" ? "active" : ""} onClick={() => setSubTab("stock")}>Stock</button>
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
              subtitle="PDF or photo. BusinessOS reads the products and cases and puts them in Inbox to check."
              buttonLabel="Upload file or photo"
              onCompleted={(res) => {
                setMessage(res.summaryMessage);
                void load();
              }}
            />
            <button type="button" className="btn btn-sm" onClick={() => setShowManual((v) => !v)}>
              {showManual ? "Close" : "Enter a delivery by hand"}
            </button>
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
                <ConfiguredCustomFieldSections fields={customFields} sections={formSections} values={newProdCustom} onChange={setNewProdCustom} />
              </form>
            )}
          </div>

          <div className="card">
            <h3 className="card-title">Stock on hand ({balances.length})</h3>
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
                      <tr key={`${b.locationId}-${b.productId}`} style={{ background: selectedRecordId === b.productId ? "var(--primary-soft)" : undefined }}>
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
                        <td>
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
          </div>
        </>
      )}

      {subTab === "receiving" && (
        <ReceivingView token={token} selectedLocationId={selectedLocationId} onConfirmed={() => void load()} />
      )}

      {subTab === "adjust" && (
        <div style={{ display: "grid", gap: "1rem" }}>
          <div className="two-col-grid">
            <div className="card">
              <h3 className="card-title">Physical Cycle Count</h3>
              <form onSubmit={submitPhysicalCount} className="form-grid">
                <label>Product<select value={productId} onChange={(e) => setProductId(e.target.value)}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <label>Counted Units<input value={countEaches} onChange={(e) => setCountEaches(e.target.value)} required /></label>
                <label>Reason<input value={countReason} onChange={(e) => setCountReason(e.target.value)} /></label>
                <button type="submit" className="btn btn-primary btn-sm">Post Physical Count</button>
              </form>
            </div>

            <div className="card">
              <h3 className="card-title">Adjustment / Store Transfer</h3>
              <form onSubmit={submitAdjustment} className="form-grid">
                <label>
                  Type
                  <select value={adjType} onChange={(e) => setAdjType(e.target.value as typeof adjType)}>
                    <option value="shrinkage_damage">Shrinkage / Damage</option>
                    <option value="transfer_out">Transfer to Another Store</option>
                    <option value="compensating_correction">Compensating Correction</option>
                  </select>
                </label>
                <label>Product<select value={productId} onChange={(e) => setProductId(e.target.value)}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <label>Units<input value={adjQty} onChange={(e) => setAdjQty(e.target.value)} required /></label>
                {adjType === "transfer_out" && (
                  <label>
                    Destination Store
                    <select value={transferDestId} onChange={(e) => setTransferDestId(e.target.value)}>
                      {locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                    </select>
                  </label>
                )}
                <label>Reason<input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} required /></label>
                <button type="submit" className="btn btn-primary btn-sm">Record Adjustment</button>
              </form>
            </div>
          </div>

          <div className="card">
            <h3 className="card-title">Recent Ledger Movements ({movements.length})</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Store</th><th>Product</th><th>Type</th><th>Change</th><th>Note</th><th>When</th></tr></thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td><span className="badge">{m.location.code}</span></td>
                      <td>{m.product.name}</td>
                      <td><code>{m.movementType}</code></td>
                      <td className="tabular"><strong>{m.quantityDeltaEaches}</strong></td>
                      <td>{m.note ?? ""}</td>
                      <td className="tabular">{new Date(m.occurredAtUtc).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "pos" && (
        <div style={{ display: "grid", gap: "1rem" }}>
          <div className="card">
            <h3 className="card-title">Ingest Store POS Export (CSV)</h3>
            <p style={{ margin: "0 0 0.75rem", fontSize: "0.84rem", color: "var(--muted)" }}>
              Re-importing matching transactions never duplicates ledger stock movements. Unmatched SKUs are flagged during preview before committing.
            </p>
            <label className="btn btn-primary btn-sm" style={{ flexDirection: "row", color: "#ffffff", cursor: "pointer" }}>
              <span>+ Choose POS CSV Export</span>
              <input type="file" accept=".csv,.txt" onChange={handlePosFile} style={{ display: "none" }} />
            </label>

            {previewResult && (
              <div className="inline-edit-box" style={{ marginTop: "0.85rem" }}>
                <div><strong>Matched rows:</strong> {previewResult.matchedCount} · <strong>Unmatched SKUs:</strong> {previewResult.unmatchedSkus.join(", ") || "None"}</div>
                <div style={{ marginTop: "0.5rem" }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void commitPosImport()}>Commit Import Batch</button>
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <h3 className="card-title">POS Import History ({imports.length})</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Store</th><th>File</th><th>Status</th><th>Matched / Unmatched</th><th>Committed</th></tr></thead>
                <tbody>
                  {imports.map((imp) => (
                    <tr key={imp.id}>
                      <td><span className="badge">{imp.location.code}</span></td>
                      <td>{imp.fileName}</td>
                      <td><span className={`badge ${imp.status === "committed" ? "badge-ok" : "badge-medium"}`}>{imp.status}</span></td>
                      <td>{imp.summary?.matchedCount ?? 0} matched / {imp.summary?.unmatchedCount ?? 0} unmatched</td>
                      <td className="tabular">{imp.committedAt ? new Date(imp.committedAt).toLocaleString() : "Preview only"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
