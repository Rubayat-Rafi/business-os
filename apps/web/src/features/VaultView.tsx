import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api.ts";
import { ConfiguredCustomFieldSections, InlineConfigRequestWidget, useModuleMetadata } from "../components/MetadataRenderer.tsx";
import { PdfDropSave } from "../components/PdfDropSave.tsx";
import { SourcePreviewPanel } from "../components/SourcePreviewPanel.tsx";

interface DocRow {
  id: string;
  title: string;
  documentType: string;
  status: string;
  dueDate: string | null;
  expiryDate: string | null;
  amount: string | null;
  customFields: Record<string, unknown>;
}

interface ObligationRow {
  id: string;
  documentId: string;
  locationId: string | null;
  obligationType: string;
  title: string;
  periodLabel: string | null;
  dueDate: string | null;
  expiryDate: string | null;
  amount: string | null;
  status: string;
  assignedUserId: string | null;
  notes: string | null;
  updatedAt: string;
  document: { id: string; title: string; documentType: string; referenceNumber: string | null };
  location: { id: string; code: string; name: string } | null;
  reminders: Array<{ id: string; offsetDays: number; scheduledForUtc: string; status: string }>;
  events: Array<{ id: string; eventType: string; note: string | null; createdAt: string }>;
}

interface OrgMember {
  userId: string;
  role: string;
  email: string;
  displayName: string;
}

const FOLDERS = [
  { key: "license", label: "Licensing", desc: "Liquor, Tobacco, Lottery, Fuel Tank, Business" },
  { key: "utility_bill", label: "Electricity & Water Bills", desc: "Power, Water, Gas, Internet" },
  { key: "fuel_delivery", label: "Fuel Tickets & Invoices", desc: "Fuel delivery receipts & supplier bills" },
  { key: "insurance_permit", label: "Insurance & Permits", desc: "Store insurance, health & safety permits" },
  { key: "general_document", label: "Other Store Files", desc: "Receipts, vendor agreements, misc files" },
] as const;

export function VaultView({
  token,
  locations,
  selectedLocationId,
  selectedRecordId,
}: {
  token: string;
  locations: Array<{ id: string; code: string; name: string }>;
  selectedLocationId: string;
  selectedRecordId?: string;
}) {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [obligations, setObligations] = useState<ObligationRow[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [viewMode, setViewMode] = useState<"folders" | "obligations">(selectedRecordId ? "obligations" : "folders");
  const [activeFolder, setActiveFolder] = useState<"license" | "utility_bill" | "fuel_delivery" | "insurance_permit" | "general_document">("license");
  const [search, setSearch] = useState("");
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);

  // Document edit state
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editFolder, setEditFolder] = useState("license");
  const [editDueDate, setEditDueDate] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [newDocCustom, setNewDocCustom] = useState<Record<string, unknown>>({});

  // Create obligation state
  const [showNewOb, setShowNewOb] = useState(false);
  const [obTitle, setObTitle] = useState("");
  const [obType, setObType] = useState("license_renewal");
  const [obDocId, setObDocId] = useState("");
  const [obDueDate, setObDueDate] = useState("");
  const [obAmount, setObAmount] = useState("");

  // Selected / Edited Obligation state
  const [activeObId, setActiveObId] = useState<string>(selectedRecordId ?? "");
  const [editObDue, setEditObDue] = useState("");
  const [editObAmount, setEditObAmount] = useState("");
  const [editObAssignee, setEditObAssignee] = useState("");
  const [editObReason, setEditObReason] = useState("");
  const [proofDocId, setProofDocId] = useState("");
  const [renewNextDate, setRenewNextDate] = useState("");

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const { fields: customFields, sections: formSections, tableColumns } = useModuleMetadata(token, "document", selectedLocationId || undefined);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (selectedLocationId) qs.set("locationId", selectedLocationId);
      if (search.trim()) qs.set("search", search.trim());
      const [docList, obList, memberList] = await Promise.all([
        apiRequest<DocRow[]>("/documents", { token }),
        apiRequest<ObligationRow[]>(`/obligations${qs.toString() ? `?${qs.toString()}` : ""}`, { token }),
        apiRequest<OrgMember[]>("/organizations/members", { token }).catch(() => []),
      ]);
      setDocs(docList);
      setObligations(obList);
      setMembers(memberList);
      if (docList[0] && !obDocId) setObDocId(docList[0].id);

      const matchedOb = (selectedRecordId && obList.find((o) => o.id === selectedRecordId)) || obList.find((o) => o.id === activeObId);
      if (matchedOb) {
        setActiveObId(matchedOb.id);
        setEditObDue((matchedOb.dueDate ?? matchedOb.expiryDate ?? "").slice(0, 10));
        setEditObAmount(matchedOb.amount ?? "");
        setEditObAssignee(matchedOb.assignedUserId ?? "");
      } else if (selectedRecordId && docList.some((d) => d.id === selectedRecordId)) {
        setViewMode("folders");
        setPreviewDocId(selectedRecordId);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [token, selectedLocationId, search, obDocId, selectedRecordId, activeObId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (selectedRecordId) {
      if (obligations.some((o) => o.id === selectedRecordId)) {
        setViewMode("obligations");
        setActiveObId(selectedRecordId);
      } else if (docs.some((d) => d.id === selectedRecordId)) {
        setViewMode("folders");
        setPreviewDocId(selectedRecordId);
      }
    }
  }, [selectedRecordId, obligations, docs]);

  async function saveDocEdit(docId: string) {
    setError("");
    try {
      await apiRequest(`/documents/${docId}`, {
        token,
        method: "PATCH",
        body: {
          title: editTitle.trim(),
          documentType: editFolder,
          ...(editDueDate ? { dueDate: new Date(`${editDueDate}T12:00:00Z`).toISOString() } : {}),
          ...(editAmount ? { amount: editAmount } : {}),
        },
      });
      setEditingDocId(null);
      setMessage("File details saved.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function createObligation(e: React.FormEvent) {
    e.preventDefault();
    if (!obDocId) return;
    setError("");
    try {
      const targetLoc = selectedLocationId || locations[0]?.id || null;
      await apiRequest("/obligations", {
        token,
        method: "POST",
        body: {
          documentId: obDocId,
          locationId: targetLoc,
          obligationType: obType,
          title: obTitle,
          dueDate: obDueDate ? new Date(`${obDueDate}T12:00:00Z`).toISOString() : null,
          amount: obAmount || null,
          verifyNow: Boolean(obDueDate),
        },
      });
      setObTitle("");
      setObAmount("");
      setShowNewOb(false);
      setMessage("Recurring bill / renewal created with reminders scheduled.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveObligationEdit(ob: ObligationRow) {
    setError("");
    try {
      await apiRequest(`/obligations/${ob.id}`, {
        token,
        method: "PATCH",
        body: {
          dueDate: editObDue ? new Date(`${editObDue}T12:00:00Z`).toISOString() : null,
          amount: editObAmount || null,
          assignedUserId: editObAssignee || null,
          expectedUpdatedAt: ob.updatedAt,
          reason: editObReason || "Verified or corrected bill details",
        },
      });
      setEditObReason("");
      setMessage("Bill / renewal updated and reminders recalculated without duplicates.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function resolveObligation(id: string, resolutionStatus: "paid" | "renewed") {
    setError("");
    try {
      await apiRequest(`/obligations/${id}/resolve`, {
        token,
        method: "POST",
        body: { resolutionStatus, ...(proofDocId ? { proofDocumentId: proofDocId } : {}), note: `Marked ${resolutionStatus}` },
      });
      setMessage(`Marked ${resolutionStatus}; open reminders canceled.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function snoozeObligation(id: string) {
    setError("");
    const inSevenDays = new Date(Date.now() + 7 * 86_400_000).toISOString();
    try {
      await apiRequest(`/obligations/${id}/snooze`, {
        token,
        method: "POST",
        body: { snoozedUntil: inSevenDays, note: "Snoozed 7 days" },
      });
      setMessage("Reminders snoozed for 7 days.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function renewNextPeriod(id: string) {
    setError("");
    try {
      await apiRequest(`/obligations/${id}/renew`, {
        token,
        method: "POST",
        body: {
          nextDueDate: renewNextDate ? new Date(`${renewNextDate}T12:00:00Z`).toISOString() : null,
          ...(proofDocId ? { proofDocumentId: proofDocId } : {}),
          note: "Renewed into next period",
        },
      });
      setRenewNextDate("");
      setMessage("Previous period preserved and next renewal period scheduled.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function exportCsv() {
    const res = await fetch("/api/v1/documents/export", { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    const blob = new Blob([text], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "bills-and-documents-export.csv";
    a.click();
  }

  const currentFolderMeta = FOLDERS.find((f) => f.key === activeFolder) ?? FOLDERS[0];
  const folderDocs = docs.filter((d) => {
    const norm = FOLDERS.some((f) => f.key === d.documentType) ? d.documentType : "general_document";
    const matchesSearch = !search.trim() || d.title.toLowerCase().includes(search.toLowerCase());
    return norm === activeFolder && matchesSearch;
  });
  const activeOb = obligations.find((o) => o.id === activeObId) ?? obligations[0] ?? null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Bills &amp; Renewals</h1>
          <p className="page-subtitle">Store folders for licenses &amp; utility bills plus recurring deadlines, assignments, proof, and renewal history.</p>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem", alignItems: "center" }}>
          <button type="button" className={`btn btn-sm ${viewMode === "folders" ? "btn-primary" : ""}`} onClick={() => setViewMode("folders")}>
            Folders &amp; Files ({docs.length})
          </button>
          <button type="button" className={`btn btn-sm ${viewMode === "obligations" ? "btn-primary" : ""}`} onClick={() => setViewMode("obligations")}>
            Bills &amp; Renewals ({obligations.length})
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void exportCsv()}>Export CSV</button>
          <InlineConfigRequestWidget token={token} moduleKey="document" />
        </div>
      </div>

      {message && <div className="alert-banner">{message}</div>}
      {error && <div role="alert" className="alert-banner error">{error}</div>}

      <div style={{ marginBottom: "1rem", display: "flex", gap: "0.5rem" }}>
        <input
          style={{ flex: 1, maxWidth: 360 }}
          placeholder="Search files, bills, or licenses..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {viewMode === "folders" && (
        <>
          <div className="folder-grid">
            {FOLDERS.map((folder) => {
              const count = docs.filter((d) => (FOLDERS.some((f) => f.key === d.documentType) ? d.documentType : "general_document") === folder.key).length;
              return (
                <button
                  key={folder.key}
                  type="button"
                  className={`folder-card ${activeFolder === folder.key ? "active" : ""}`}
                  onClick={() => {
                    setActiveFolder(folder.key);
                    setEditingDocId(null);
                  }}
                >
                  <div className="folder-icon-row">
                    <span style={{ fontSize: "1.15rem" }} aria-hidden="true">📁</span>
                    <span className="badge">{count}</span>
                  </div>
                  <div className="folder-name">{folder.label}</div>
                  <div className="folder-meta">{folder.desc}</div>
                </button>
              );
            })}
          </div>

          <div className="card">
            <PdfDropSave
              token={token}
              targetHint={activeFolder === "fuel_delivery" ? "fuel" : activeFolder}
              locationId={selectedLocationId || locations[0]?.id}
              title={`Upload into ${currentFolderMeta.label}`}
              subtitle="Uploads are queued to Inbox for source verification before posting."
              buttonLabel="+ Upload File"
              onCompleted={(res) => {
                setMessage(res.summaryMessage);
                void load();
              }}
            />

            <ConfiguredCustomFieldSections fields={customFields} sections={formSections} values={newDocCustom} onChange={setNewDocCustom} />

            <div className="table-wrap" style={{ marginTop: "0.75rem" }}>
              <table>
                <thead>
                  <tr>
                    <th>File Name</th>
                    <th>Due / Expiry</th>
                    <th>Amount</th>
                    <th>Status</th>
                    {tableColumns.map((col) => <th key={col}>{col}</th>)}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {folderDocs.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <strong>{d.title}</strong>
                        {editingDocId === d.id && (
                          <div className="inline-edit-box">
                            <div className="form-grid">
                              <label>Name<input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} /></label>
                              <label>
                                Folder
                                <select value={editFolder} onChange={(e) => setEditFolder(e.target.value)}>
                                  {FOLDERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                                </select>
                              </label>
                              <label>Due Date<input type="date" value={editDueDate} onChange={(e) => setEditDueDate(e.target.value)} /></label>
                              <label>Amount ($)<input value={editAmount} onChange={(e) => setEditAmount(e.target.value)} /></label>
                            </div>
                            <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.55rem" }}>
                              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveDocEdit(d.id)}>Save</button>
                              <button type="button" className="btn btn-sm" onClick={() => setEditingDocId(null)}>Cancel</button>
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="tabular">{(d.expiryDate ?? d.dueDate)?.slice(0, 10) ?? "—"}</td>
                      <td className="tabular">{d.amount ? `$${d.amount}` : "—"}</td>
                      <td><span className={`badge ${d.status === "verified" ? "badge-ok" : "badge-indigo"}`}>{d.status}</span></td>
                      {tableColumns.map((col) => (
                        <td key={col}>{String(d.customFields?.[col] ?? "—")}</td>
                      ))}
                      <td style={{ display: "flex", gap: "0.35rem" }}>
                        <button type="button" className="btn btn-sm" onClick={() => setPreviewDocId(previewDocId === d.id ? null : d.id)}>Preview</button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setEditingDocId(d.id);
                            setEditTitle(d.title);
                            setEditFolder(FOLDERS.some((f) => f.key === d.documentType) ? d.documentType : "general_document");
                            setEditDueDate((d.expiryDate ?? d.dueDate ?? "").slice(0, 10));
                            setEditAmount(d.amount ?? "");
                          }}
                        >
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {previewDocId && (
            <div className="card">
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                <h3 className="card-title" style={{ margin: 0 }}>Source File Preview</h3>
                <button type="button" className="btn btn-sm" onClick={() => setPreviewDocId(null)}>Close Preview</button>
              </div>
              <SourcePreviewPanel token={token} documentId={previewDocId} />
            </div>
          )}
        </>
      )}

      {viewMode === "obligations" && (
        <div style={{ display: "grid", gap: "1rem" }}>
          <div className="card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
              <h3 className="card-title" style={{ margin: 0 }}>Recurring Bills &amp; Renewals ({obligations.length})</h3>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNewOb((v) => !v)}>
                {showNewOb ? "Cancel" : "+ New Bill / Renewal"}
              </button>
            </div>

            {showNewOb && (
              <form onSubmit={createObligation} className="inline-edit-box" style={{ marginBottom: "1rem" }}>
                <div className="form-grid">
                  <label>Title<input value={obTitle} onChange={(e) => setObTitle(e.target.value)} required placeholder="Tobacco License Renewal" /></label>
                  <label>
                    Type
                    <select value={obType} onChange={(e) => setObType(e.target.value)}>
                      <option value="license_renewal">License Renewal</option>
                      <option value="utility_bill">Utility Bill</option>
                      <option value="insurance">Insurance</option>
                      <option value="permit">Permit</option>
                      <option value="lease">Lease</option>
                      <option value="tax_filing">Tax Filing</option>
                    </select>
                  </label>
                  <label>
                    Source File
                    <select value={obDocId} onChange={(e) => setObDocId(e.target.value)} required>
                      {docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                    </select>
                  </label>
                  <label>Due / Expiry Date<input type="date" value={obDueDate} onChange={(e) => setObDueDate(e.target.value)} /></label>
                  <label>Amount ($)<input value={obAmount} onChange={(e) => setObAmount(e.target.value)} placeholder="150.00" /></label>
                  <button type="submit" className="btn btn-primary btn-sm">Create Obligation</button>
                </div>
              </form>
            )}

            <div className="two-col-grid" style={{ gridTemplateColumns: "1fr 1.15fr" }}>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Title</th><th>Store</th><th>Date</th><th>Status</th></tr></thead>
                  <tbody>
                    {obligations.map((o) => (
                      <tr
                        key={o.id}
                        style={{ cursor: "pointer", background: activeOb?.id === o.id ? "var(--primary-soft)" : undefined }}
                        onClick={() => {
                          setActiveObId(o.id);
                          setEditObDue((o.dueDate ?? o.expiryDate ?? "").slice(0, 10));
                          setEditObAmount(o.amount ?? "");
                          setEditObAssignee(o.assignedUserId ?? "");
                        }}
                      >
                        <td><strong>{o.title}</strong></td>
                        <td><span className="badge">{o.location?.code ?? "All"}</span></td>
                        <td className="tabular">{(o.dueDate ?? o.expiryDate)?.slice(0, 10) ?? "Needs date"}</td>
                        <td>
                          <span className={`badge ${o.status === "overdue" ? "badge-high" : o.status === "paid" || o.status === "renewed" ? "badge-ok" : "badge-medium"}`}>
                            {o.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {activeOb && (
                <div className="inline-edit-box" style={{ marginTop: 0 }}>
                  <h4 style={{ margin: "0 0 0.5rem" }}>{activeOb.title}</h4>
                  <div className="form-grid">
                    <label>Due / Expiry Date<input type="date" value={editObDue} onChange={(e) => setEditObDue(e.target.value)} /></label>
                    <label>Amount ($)<input value={editObAmount} onChange={(e) => setEditObAmount(e.target.value)} /></label>
                    <label>
                      Assigned Owner
                      <select value={editObAssignee} onChange={(e) => setEditObAssignee(e.target.value)}>
                        <option value="">Unassigned</option>
                        {members.map((m) => <option key={m.userId} value={m.userId}>{m.displayName} ({m.role})</option>)}
                      </select>
                    </label>
                    <label>Correction Note<input value={editObReason} onChange={(e) => setEditObReason(e.target.value)} placeholder="Verified against renewal notice" /></label>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", marginTop: "0.75rem" }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveObligationEdit(activeOb)}>Save Corrections</button>
                    <button type="button" className="btn btn-sm" onClick={() => void resolveObligation(activeOb.id, "paid")}>Mark Paid</button>
                    <button type="button" className="btn btn-sm" onClick={() => void snoozeObligation(activeOb.id)}>Snooze 7d</button>
                  </div>

                  <div style={{ marginTop: "0.85rem", paddingTop: "0.75rem", borderTop: "1px solid var(--border)" }}>
                    <div className="form-grid">
                      <label>
                        Proof Document (Optional)
                        <select value={proofDocId} onChange={(e) => setProofDocId(e.target.value)}>
                          <option value="">Same source document</option>
                          {docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                        </select>
                      </label>
                      <label>Next Period Date<input type="date" value={renewNextDate} onChange={(e) => setRenewNextDate(e.target.value)} /></label>
                      <button type="button" className="btn btn-sm" onClick={() => void renewNextPeriod(activeOb.id)}>Renew Next Period</button>
                    </div>
                  </div>

                  <div style={{ marginTop: "0.85rem", fontSize: "0.78rem", color: "var(--muted)" }}>
                    Reminders: {activeOb.reminders.length} scheduled/logged · Events: {activeOb.events.map((ev) => ev.eventType).join(" → ")}
                  </div>

                  <div style={{ marginTop: "0.85rem" }}>
                    <SourcePreviewPanel token={token} documentId={activeOb.documentId} compact />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
