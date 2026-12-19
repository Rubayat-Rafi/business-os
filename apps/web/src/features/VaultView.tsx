import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Eye, FileText, Folder, Pencil, Plus } from "lucide-react";
import { apiDownload, apiRequest, errorText } from "../api.ts";
import { SegmentedMeterBar } from "../components/Charts.tsx";
import { InlineConfigRequestWidget, useModuleMetadata } from "../components/MetadataRenderer.tsx";
import { PdfDropSave } from "../components/PdfDropSave.tsx";
import { SourcePreviewPanel } from "../components/SourcePreviewPanel.tsx";
import { Badge, Empty, Sheet, TableSkeleton, daysAgo, money, shortDate, storeLabel, type Tone } from "../components/ui.tsx";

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

type LocationRow = { id: string; code: string; name: string };

const FOLDERS = [
  { key: "license", label: "Licenses", desc: "Liquor, tobacco, lottery, fuel tank, business" },
  { key: "utility_bill", label: "Utility bills", desc: "Power, water, gas, internet" },
  { key: "fuel_delivery", label: "Fuel tickets and invoices", desc: "Delivery tickets and vendor bills" },
  { key: "insurance_permit", label: "Insurance and permits", desc: "Store insurance, health and safety permits" },
  { key: "general_document", label: "Other files", desc: "Receipts, vendor agreements, other papers" },
] as const;

type FolderKey = (typeof FOLDERS)[number]["key"];

const TYPES: Record<string, string> = {
  license_renewal: "License renewal",
  utility_bill: "Utility bill",
  insurance: "Insurance",
  permit: "Permit",
  lease: "Lease",
  tax_filing: "Tax filing",
  other: "Other",
};

const STATUS: Record<string, { label: string; tone: Tone }> = {
  overdue: { label: "Overdue", tone: "alert" },
  due: { label: "Due", tone: "warn" },
  upcoming: { label: "Coming up", tone: "info" },
  draft: { label: "Not checked", tone: "warn" },
  verified: { label: "Checked", tone: "info" },
  paid: { label: "Paid", tone: "ok" },
  renewed: { label: "Renewed", tone: "ok" },
  waived: { label: "Waived", tone: "neutral" },
  canceled: { label: "Canceled", tone: "neutral" },
};

const CLOSED = ["paid", "renewed", "waived", "canceled"];

const EVENT_LABEL: Record<string, string> = {
  created_needs_review: "Added, date not checked",
  created_verified: "Added",
  corrected: "Changed",
  verified: "Checked",
  paid: "Paid",
  renewed: "Renewed",
  waived: "Waived",
  canceled: "Canceled",
  snoozed: "Reminders paused",
};

function statusOf(s: string) {
  return STATUS[s] ?? { label: s.replace(/_/g, " "), tone: "neutral" as Tone };
}

function folderOf(documentType: string): FolderKey {
  return (FOLDERS.some((f) => f.key === documentType) ? documentType : "general_document") as FolderKey;
}

function whenText(date: string | null): string {
  const ago = daysAgo(date);
  if (ago === null) return "";
  if (ago === 0) return "today";
  if (ago > 0) return `${ago} day${ago === 1 ? "" : "s"} late`;
  return `in ${-ago} day${ago === -1 ? "" : "s"}`;
}

function toIsoNoon(date: string): string {
  return new Date(`${date}T12:00:00Z`).toISOString();
}

function cleanAmount(v: string): string {
  return v.replace(/[$,\s]/g, "");
}

function okAmount(v: string): boolean {
  return !v.trim() || /^\d+(?:\.\d{1,4})?$/.test(cleanAmount(v));
}

export function VaultView({
  token,
  locations,
  selectedLocationId,
  selectedRecordId,
  onSelectRecord,
}: {
  token: string;
  locations: LocationRow[];
  selectedLocationId: string;
  selectedRecordId?: string;
  onSelectRecord?: (id: string) => void;
}) {
  const lastHandledRecordId = useRef("");
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [obligations, setObligations] = useState<ObligationRow[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [tab, setTab] = useState<"due" | "files">("due");
  const [showClosed, setShowClosed] = useState(false);
  const [activeFolder, setActiveFolder] = useState<FolderKey>("license");
  const [search, setSearch] = useState("");
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [editDoc, setEditDoc] = useState<DocRow | null>(null);
  const [activeObId, setActiveObId] = useState("");
  const [showNewOb, setShowNewOb] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const { tableColumns } = useModuleMetadata(token, "document", selectedLocationId || undefined);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (selectedLocationId) qs.set("locationId", selectedLocationId);
      const [docList, obList, memberList] = await Promise.all([
        apiRequest<DocRow[]>(`/documents${qs.toString() ? `?${qs.toString()}` : ""}`, { token }),
        apiRequest<ObligationRow[]>(`/obligations${qs.toString() ? `?${qs.toString()}` : ""}`, { token }),
        apiRequest<OrgMember[]>("/organizations/members", { token }).catch(() => [] as OrgMember[]),
      ]);
      setDocs(docList);
      setObligations(obList);
      setMembers(memberList);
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

  // Opened from Today or the assistant: show that bill or that file once per deep link.
  useEffect(() => {
    if (!selectedRecordId) {
      lastHandledRecordId.current = "";
      return;
    }
    if (lastHandledRecordId.current === selectedRecordId) return;
    if (obligations.some((o) => o.id === selectedRecordId)) {
      lastHandledRecordId.current = selectedRecordId;
      setTab("due");
      setActiveObId(selectedRecordId);
    } else if (docs.some((d) => d.id === selectedRecordId)) {
      const d = docs.find((x) => x.id === selectedRecordId)!;
      lastHandledRecordId.current = selectedRecordId;
      setTab("files");
      setActiveFolder(folderOf(d.documentType));
      setPreviewDocId(d.id);
    }
  }, [selectedRecordId, obligations, docs]);

  const q = search.trim().toLowerCase();

  const dueRows = useMemo(() => {
    return obligations
      .filter((o) => (showClosed ? true : !CLOSED.includes(o.status)))
      .filter((o) => !q || o.title.toLowerCase().includes(q) || (o.location?.name ?? "").toLowerCase().includes(q))
      .sort((a, b) => {
        const da = a.dueDate ?? a.expiryDate ?? "9999";
        const db = b.dueDate ?? b.expiryDate ?? "9999";
        return da.localeCompare(db);
      });
  }, [obligations, showClosed, q]);

  const openCount = obligations.filter((o) => !CLOSED.includes(o.status)).length;
  const overdueCount = obligations.filter((o) => o.status === "overdue").length;
  const dueSoon = obligations.filter((o) => {
    if (CLOSED.includes(o.status)) return false;
    const ago = daysAgo(o.dueDate ?? o.expiryDate);
    return ago !== null && ago <= 0 && ago >= -30;
  });
  const dueSoonAmount = dueSoon.reduce((sum, o) => sum + (Number(o.amount) || 0), 0);

  const folderDocs = docs.filter((d) => folderOf(d.documentType) === activeFolder && (!q || d.title.toLowerCase().includes(q)));
  const currentFolder = FOLDERS.find((f) => f.key === activeFolder) ?? FOLDERS[0];
  const activeOb = obligations.find((o) => o.id === activeObId) ?? null;

  async function exportCsv() {
    setError("");
    try {
      await apiDownload("/documents/export", token, "bills-and-files.csv");
    } catch (err) {
      setError(errorText(err));
    }
  }

  function done(msg: string) {
    setMessage(msg);
    void load();
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Bills &amp; Renewals</h1>
          <p className="page-subtitle">Licenses, bills and permits for each store, with due dates and reminders.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" onClick={() => void exportCsv()}>
            <Download />
            Download list
          </button>
          <InlineConfigRequestWidget token={token} moduleKey="document" />
          {tab === "due" && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNewOb(true)}>
              <Plus />
              Add a due date
            </button>
          )}
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Open</div>
          <div className="kpi-value">{openCount}</div>
          <div className="kpi-meta">Bills and renewals not yet paid or renewed</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Overdue</div>
          <div className="kpi-value" style={{ color: overdueCount > 0 ? "var(--danger-text)" : undefined }}>
            {overdueCount}
          </div>
          <div className="kpi-meta">Past the due date</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Due in 30 days</div>
          <div className="kpi-value">{dueSoon.length}</div>
          <div className="kpi-meta">{dueSoonAmount > 0 ? `${money(dueSoonAmount)} in total` : "No amounts entered"}</div>
        </div>
      </div>

      <section className="qb-widget" style={{ marginBottom: "1rem" }}>
        <div className="qb-widget-head">
          <span className="qb-widget-title">Bills &amp; Compliance Health</span>
          <span className="small muted">{dueSoonAmount > 0 ? `${money(dueSoonAmount)} due soon` : `${openCount} open items`}</span>
        </div>
        <SegmentedMeterBar
          emptyLabel="No open bills or renewals"
          segments={[
            {
              key: "overdue",
              label: "Overdue",
              value: overdueCount,
              color: "#d52b1e",
              onClick: () => setTab("due"),
            },
            {
              key: "due_soon",
              label: "Due in 30 days",
              value: dueSoon.length,
              color: "#e97700",
              onClick: () => setTab("due"),
            },
            {
              key: "upcoming",
              label: "Scheduled later",
              value: Math.max(0, openCount - overdueCount - dueSoon.length),
              color: "#2ca01c",
              onClick: () => setTab("due"),
            },
          ]}
        />
      </section>

      <div className="toolbar-row">
        <div className="segmented">
          <button type="button" className={tab === "due" ? "active" : ""} onClick={() => setTab("due")}>
            Due dates ({openCount})
          </button>
          <button type="button" className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>
            Files ({docs.length})
          </button>
        </div>
        <input
          className="search-input"
          placeholder={tab === "due" ? "Search bills and renewals" : "Search files"}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search"
        />
      </div>

      {message && (
        <div role="status" className="alert-banner ok">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="alert-banner error">
          {error}
        </div>
      )}

      {tab === "due" && (
        <div className="card flush">
          <div className="card-header">
            <span className="small muted">Click a row to change the date, mark it paid, or renew it.</span>
            <label className="row small" style={{ fontWeight: 500 }}>
              <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} style={{ width: "auto" }} />
              Show paid and renewed
            </label>
          </div>
          {loading && obligations.length === 0 ? (
            <TableSkeleton columns={6} rows={6} />
          ) : dueRows.length === 0 ? (
            <Empty title={obligations.length === 0 ? "No due dates yet" : "Nothing open"}>
              {obligations.length === 0
                ? "Upload a license or a bill under Files, then add its due date here."
                : "Every bill and renewal here is paid or renewed."}
            </Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Bill or renewal</th>
                    <th>Store</th>
                    <th>Due</th>
                    <th className="num">Amount</th>
                    <th>Assigned to</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {dueRows.map((o) => {
                    const due = o.dueDate ?? o.expiryDate;
                    const st = statusOf(o.status);
                    const who = members.find((m) => m.userId === o.assignedUserId)?.displayName;
                    return (
                      <tr key={o.id} className="clickable" onClick={() => setActiveObId(o.id)}>
                        <td>
                          <div style={{ fontWeight: 550 }}>{o.title}</div>
                          <div className="small muted">{TYPES[o.obligationType] ?? o.obligationType}</div>
                        </td>
                        <td>{o.location ? <span className="store-tag">{o.location.code}</span> : <span className="muted">All stores</span>}</td>
                        <td>
                          {due ? (
                            <>
                              <div>{shortDate(due)}</div>
                              {!CLOSED.includes(o.status) && <div className="small muted">{whenText(due)}</div>}
                            </>
                          ) : (
                            <span className="muted">No date</span>
                          )}
                        </td>
                        <td className="num">{o.amount ? money(o.amount) : ""}</td>
                        <td>{who ?? <span className="muted">Nobody</span>}</td>
                        <td>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "files" && (
        <>
          <div className="folder-grid">
            {FOLDERS.map((folder) => {
              const n = docs.filter((d) => folderOf(d.documentType) === folder.key).length;
              return (
                <button
                  key={folder.key}
                  type="button"
                  className={`folder-card ${activeFolder === folder.key ? "active" : ""}`}
                  onClick={() => setActiveFolder(folder.key)}
                >
                  <div className="folder-icon-row">
                    <Folder size={18} color="var(--primary)" />
                    <Badge>{n}</Badge>
                  </div>
                  <div className="folder-name">{folder.label}</div>
                  <div className="folder-meta">{folder.desc}</div>
                </button>
              );
            })}
          </div>

          <PdfDropSave
            token={token}
            targetHint={activeFolder === "fuel_delivery" ? "fuel" : activeFolder}
            locationId={selectedLocationId || locations[0]?.id}
            title={`Add to ${currentFolder.label.toLowerCase()}`}
            subtitle="A PDF, a scan, or a phone photo. The values read from it wait in Inbox until you check them."
            onCompleted={(res) => done(res.summaryMessage)}
          />

          <div className="card flush">
            {loading && docs.length === 0 ? (
              <TableSkeleton columns={5 + tableColumns.length} rows={5} />
            ) : folderDocs.length === 0 ? (
              <Empty title="No files here yet">Upload one above.</Empty>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>Due or expires</th>
                      <th className="num">Amount</th>
                      <th>Status</th>
                      {tableColumns.map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {folderDocs.map((d) => {
                      const st = statusOf(d.status);
                      return (
                        <tr key={d.id}>
                          <td>
                            <div className="row" style={{ flexWrap: "nowrap" }}>
                              <FileText size={16} color="var(--muted)" />
                              <span style={{ fontWeight: 550 }}>{d.title}</span>
                            </div>
                          </td>
                          <td>{shortDate(d.expiryDate ?? d.dueDate) || <span className="muted">None</span>}</td>
                          <td className="num">{d.amount ? money(d.amount) : ""}</td>
                          <td>
                            <Badge tone={st.tone}>{st.label}</Badge>
                          </td>
                          {tableColumns.map((col) => (
                            <td key={col}>{d.customFields?.[col] == null ? "" : String(d.customFields[col])}</td>
                          ))}
                          <td className="table-actions">
                            <div className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                              <button type="button" className="btn btn-sm" onClick={() => setPreviewDocId(d.id)}>
                                <Eye />
                                View
                              </button>
                              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditDoc(d)}>
                                <Pencil />
                                Edit
                              </button>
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
        </>
      )}

      {previewDocId && (
        <Sheet
          title={docs.find((d) => d.id === previewDocId)?.title ?? "File"}
          subtitle="The file as it was uploaded."
          onClose={() => {
            setPreviewDocId(null);
            if (selectedRecordId === previewDocId) onSelectRecord?.("");
          }}
        >
          <SourcePreviewPanel token={token} documentId={previewDocId} />
        </Sheet>
      )}

      {editDoc && (
        <EditDocSheet
          token={token}
          doc={editDoc}
          onClose={() => setEditDoc(null)}
          onSaved={(msg) => {
            setEditDoc(null);
            done(msg);
          }}
        />
      )}

      {showNewOb && (
        <NewObligationSheet
          token={token}
          docs={docs}
          locations={locations}
          defaultLocationId={selectedLocationId}
          onClose={() => setShowNewOb(false)}
          onSaved={(msg) => {
            setShowNewOb(false);
            done(msg);
          }}
        />
      )}

      {activeOb && (
        <ObligationSheet
          key={activeOb.id}
          token={token}
          ob={activeOb}
          docs={docs}
          members={members}
          onClose={() => {
            setActiveObId("");
            if (selectedRecordId === activeOb.id) onSelectRecord?.("");
          }}
          onSaved={(msg, close) => {
            if (close) {
              setActiveObId("");
              if (selectedRecordId === activeOb.id) onSelectRecord?.("");
            }
            done(msg);
          }}
        />
      )}
    </div>
  );
}

function EditDocSheet({
  token,
  doc,
  onClose,
  onSaved,
}: {
  token: string;
  doc: DocRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [title, setTitle] = useState(doc.title);
  const [folder, setFolder] = useState<string>(folderOf(doc.documentType));
  const [due, setDue] = useState((doc.expiryDate ?? doc.dueDate ?? "").slice(0, 10));
  const [amount, setAmount] = useState(doc.amount ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setError("");
    if (!title.trim()) return setError("Give the file a name.");
    if (!okAmount(amount)) return setError("The amount is not a number.");
    setSaving(true);
    try {
      await apiRequest(`/documents/${doc.id}`, {
        token,
        method: "PATCH",
        body: {
          title: title.trim(),
          documentType: folder,
          dueDate: due ? toIsoNoon(due) : null,
          amount: amount.trim() ? cleanAmount(amount) : null,
        },
      });
      onSaved("File details saved.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title="Edit file details"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving..." : "Save"}
          </button>
        </>
      }
    >
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <label>
        Name
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Folder
        <select value={folder} onChange={(e) => setFolder(e.target.value)}>
          {FOLDERS.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <div className="form-grid">
        <label>
          Due or expiry date
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label>
          Amount
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        </label>
      </div>
    </Sheet>
  );
}

function NewObligationSheet({
  token,
  docs,
  locations,
  defaultLocationId,
  onClose,
  onSaved,
}: {
  token: string;
  docs: DocRow[];
  locations: LocationRow[];
  defaultLocationId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [type, setType] = useState("license_renewal");
  const [locationId, setLocationId] = useState(defaultLocationId || locations[0]?.id || "");
  const [docId, setDocId] = useState(docs[0]?.id ?? "");
  const [due, setDue] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setError("");
    if (title.trim().length < 2) return setError("Give it a name, for example Tobacco license.");
    if (!docId) return setError("Pick the file this comes from.");
    if (!okAmount(amount)) return setError("The amount is not a number.");
    setSaving(true);
    try {
      await apiRequest("/obligations", {
        token,
        method: "POST",
        body: {
          documentId: docId,
          locationId: locationId || null,
          obligationType: type,
          title: title.trim(),
          dueDate: due ? toIsoNoon(due) : null,
          amount: amount.trim() ? cleanAmount(amount) : null,
          verifyNow: Boolean(due),
        },
      });
      onSaved(due ? "Saved. Reminders are set before the due date." : "Saved. Add a due date to get reminders.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title="Add a due date"
      subtitle="A bill or a renewal that comes back. BusinessOS reminds you before the date."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving || docs.length === 0} onClick={() => void save()}>
            {saving ? "Saving..." : "Save"}
          </button>
        </>
      }
    >
      {docs.length === 0 && (
        <div className="alert-banner" style={{ margin: 0 }}>
          Upload the bill or the license under Files first. Each due date points to its file.
        </div>
      )}
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <label>
        Name
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tobacco license" />
      </label>
      <div className="form-grid">
        <label>
          Type
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(TYPES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Store
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">All stores</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {storeLabel(l)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        File
        <select value={docId} onChange={(e) => setDocId(e.target.value)}>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
      </label>
      <div className="form-grid">
        <label>
          Due or expiry date
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label>
          Amount
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="150.00" />
        </label>
      </div>
    </Sheet>
  );
}

function ObligationSheet({
  token,
  ob,
  docs,
  members,
  onClose,
  onSaved,
}: {
  token: string;
  ob: ObligationRow;
  docs: DocRow[];
  members: OrgMember[];
  onClose: () => void;
  onSaved: (message: string, close: boolean) => void;
}) {
  const [due, setDue] = useState((ob.dueDate ?? ob.expiryDate ?? "").slice(0, 10));
  const [amount, setAmount] = useState(ob.amount ?? "");
  const [assignee, setAssignee] = useState(ob.assignedUserId ?? "");
  const [reason, setReason] = useState("");
  const [proofDocId, setProofDocId] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const st = statusOf(ob.status);
  const closed = CLOSED.includes(ob.status);

  async function run(key: string, fn: () => Promise<unknown>, msg: string, close: boolean) {
    setError("");
    setBusy(key);
    try {
      await fn();
      onSaved(msg, close);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  function save() {
    if (!okAmount(amount)) return setError("The amount is not a number.");
    void run(
      "save",
      () =>
        apiRequest(`/obligations/${ob.id}`, {
          token,
          method: "PATCH",
          body: {
            dueDate: due ? toIsoNoon(due) : null,
            amount: amount.trim() ? cleanAmount(amount) : null,
            assignedUserId: assignee || null,
            expectedUpdatedAt: ob.updatedAt,
            reason: reason.trim() || "Checked or corrected the details",
          },
        }),
      "Saved. Reminders now follow the new date.",
      false,
    );
  }

  function resolve(status: "paid" | "renewed") {
    void run(
      status,
      () =>
        apiRequest(`/obligations/${ob.id}/resolve`, {
          token,
          method: "POST",
          body: { resolutionStatus: status, ...(proofDocId ? { proofDocumentId: proofDocId } : {}), note: `Marked ${status}` },
        }),
      `Marked ${status}. Its reminders are stopped.`,
      true,
    );
  }

  function snooze() {
    void run(
      "snooze",
      () =>
        apiRequest(`/obligations/${ob.id}/snooze`, {
          token,
          method: "POST",
          body: { snoozedUntil: new Date(Date.now() + 7 * 86_400_000).toISOString(), note: "Snoozed 7 days" },
        }),
      "Reminders paused for 7 days.",
      false,
    );
  }

  function renew() {
    void run(
      "renew",
      () =>
        apiRequest(`/obligations/${ob.id}/renew`, {
          token,
          method: "POST",
          body: {
            nextDueDate: nextDate ? toIsoNoon(nextDate) : null,
            ...(proofDocId ? { proofDocumentId: proofDocId } : {}),
            note: "Renewed into next period",
          },
        }),
      "Renewed. This period is kept and the next one is added.",
      true,
    );
  }

  return (
    <Sheet title={ob.title} subtitle={`${TYPES[ob.obligationType] ?? ob.obligationType}${ob.location ? `, ${storeLabel(ob.location)}` : ""}`} onClose={onClose}>
      <div className="row">
        <Badge tone={st.tone}>{st.label}</Badge>
        {(ob.dueDate ?? ob.expiryDate) && (
          <span className="small muted">
            Due {shortDate(ob.dueDate ?? ob.expiryDate)}
            {!closed ? `, ${whenText(ob.dueDate ?? ob.expiryDate)}` : ""}
          </span>
        )}
      </div>
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}

      <div className="form-grid">
        <label>
          Due or expiry date
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label>
          Amount
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Assigned to
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Nobody</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Why it changed
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional" />
        </label>
      </div>
      <div className="row">
        <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(busy)} onClick={save}>
          {busy === "save" ? "Saving..." : "Save changes"}
        </button>
        {!closed && (
          <>
            <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => resolve("paid")}>
              Mark paid
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={Boolean(busy)} onClick={snooze}>
              Pause reminders 7 days
            </button>
          </>
        )}
      </div>

      {!closed && (
        <div className="inline-edit-box">
          <p className="section-label" style={{ marginTop: 0 }}>
            Renew for the next period
          </p>
          <div className="form-grid">
            <label>
              Next due date
              <input type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
            </label>
            <label>
              Proof file
              <select value={proofDocId} onChange={(e) => setProofDocId(e.target.value)}>
                <option value="">Same file as now</option>
                {docs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button type="button" className="btn btn-sm" style={{ marginTop: "0.6rem" }} disabled={Boolean(busy)} onClick={renew}>
            {busy === "renew" ? "Renewing..." : "Renew"}
          </button>
        </div>
      )}

      {ob.events.length > 0 && (
        <div>
          <p className="section-label">History</p>
          <div className="stack" style={{ gap: "0.35rem" }}>
            {ob.events.map((ev) => (
              <div key={ev.id} className="row small">
                <span className="muted" style={{ minWidth: 92 }}>
                  {shortDate(ev.createdAt)}
                </span>
                <span>{EVENT_LABEL[ev.eventType] ?? ev.eventType.replace(/_/g, " ")}</span>
                {ev.note && <span className="muted">{ev.note}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        {ob.reminders.filter((r) => r.status === "scheduled").length} reminder
        {ob.reminders.filter((r) => r.status === "scheduled").length === 1 ? "" : "s"} set.
      </p>

      <div>
        <p className="section-label">File</p>
        <SourcePreviewPanel token={token} documentId={ob.documentId} compact />
      </div>
    </Sheet>
  );
}
