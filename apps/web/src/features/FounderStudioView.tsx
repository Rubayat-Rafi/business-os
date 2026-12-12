import { useCallback, useEffect, useState } from "react";
import type { EffectiveFieldDefinition, OrgRole } from "@businessos/shared";
import { apiRequest } from "../api.ts";
import type { PublishedViewsResult } from "../components/MetadataRenderer.tsx";

interface OrgOption {
  id: string;
  name: string;
  slug: string;
}

interface LocationOption {
  id: string;
  code: string;
  name: string;
}

interface ConfigVersionRow {
  id: string;
  version: number;
  status: string;
  publishedAt: string | null;
}

interface ConfigRequestRow {
  id: string;
  moduleKey: string;
  requestType: string;
  title: string;
  status: string;
  resolutionNote?: string | null;
  createdAt?: string;
}

type StudioSection = "fields" | "form" | "table" | "dashboard" | "preview" | "requests";

const STUDIO_ROLES: OrgRole[] = ["org_owner", "regional_manager", "store_manager", "reviewer_accountant", "employee"];
const MODULE_OPTIONS = [
  { key: "fuel_delivery", label: "Fuel Delivery & Audit" },
  { key: "document", label: "Bills, Renewals & Documents" },
  { key: "inventory_product", label: "Inventory & Products" },
  { key: "workforce_employee", label: "Workforce & Payroll" },
];

const DEFAULT_DASHBOARD_WIDGETS = [
  { widgetKey: "bills_due", title: "Bills & Renewals Due", visible: true, order: 0 },
  { widgetKey: "fuel_checks", title: "Fuel Price Checks", visible: true, order: 1 },
  { widgetKey: "recovered_credit", title: "Credit Recovered", visible: true, order: 2 },
  { widgetKey: "low_stock", title: "Low Stock Items", visible: true, order: 3 },
  { widgetKey: "on_duty", title: "Staff On Duty", visible: true, order: 4 },
];

export function FounderStudioView({ token }: { token: string }) {
  const [section, setSection] = useState<StudioSection>("fields");
  const [orgs, setOrgs] = useState<OrgOption[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [targetOrgId, setTargetOrgId] = useState("");
  const [moduleKey, setModuleKey] = useState("fuel_delivery");

  const [fields, setFields] = useState<EffectiveFieldDefinition[]>([]);
  const [fieldLabels, setFieldLabels] = useState<Record<string, string>>({});
  const [fieldOrders, setFieldOrders] = useState<Record<string, number>>({});
  const [editingPermFieldId, setEditingPermFieldId] = useState<string | null>(null);
  const [permRole, setPermRole] = useState<OrgRole>("store_manager");
  const [permFlags, setPermFlags] = useState({ canView: true, canEdit: true, canExport: true, canAiAccess: false });

  const [versions, setVersions] = useState<ConfigVersionRow[]>([]);
  const [requests, setRequests] = useState<ConfigRequestRow[]>([]);
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});

  // Form layout editor state
  const [formSections, setFormSections] = useState<Array<{ title: string; fieldKeysText: string }>>([
    { title: "General Custom Details", fieldKeysText: "" },
  ]);

  // Table view editor state
  const [tableCols, setTableCols] = useState<Array<{ key: string; label: string; visible: boolean; order: number }>>([]);
  const [sortKey, setSortKey] = useState("createdAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  // Dashboard layout editor state
  const [dashTargetRole, setDashTargetRole] = useState<string>("");
  const [dashWidgets, setDashWidgets] = useState(DEFAULT_DASHBOARD_WIDGETS);

  // Live role/store preview state
  const [previewRole, setPreviewRole] = useState<OrgRole>("store_manager");
  const [previewLocationId, setPreviewLocationId] = useState("");
  const [previewFields, setPreviewFields] = useState<EffectiveFieldDefinition[]>([]);

  // New field form
  const [newKey, setNewKey] = useState("fld_");
  const [newLabel, setNewLabel] = useState("");
  const [newType, setNewType] = useState("text");
  const [newRequired, setNewRequired] = useState(false);

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [orgList, locList] = await Promise.all([
        apiRequest<OrgOption[]>("/organizations", { token }),
        apiRequest<LocationOption[]>("/locations", { token }).catch(() => [] as LocationOption[]),
      ]);
      setOrgs(orgList);
      setLocations(locList);
      const effectiveOrg = targetOrgId || orgList[0]?.id || "";
      if (effectiveOrg && !targetOrgId) setTargetOrgId(effectiveOrg);

      const qs = effectiveOrg
        ? `?organizationId=${encodeURIComponent(effectiveOrg)}&includeDrafts=true&includeArchived=true`
        : "?includeDrafts=true&includeArchived=true";
      const viewsQs = `?moduleKey=${encodeURIComponent(moduleKey)}${effectiveOrg ? `&organizationId=${encodeURIComponent(effectiveOrg)}` : ""}`;

      const [schema, vers, reqs, views] = await Promise.all([
        apiRequest<{ fields: EffectiveFieldDefinition[] }>(`/modules/${moduleKey}/schema${qs}`, { token }),
        apiRequest<ConfigVersionRow[]>(`/config/${moduleKey}/versions${effectiveOrg ? `?organizationId=${encodeURIComponent(effectiveOrg)}` : ""}`, { token }),
        apiRequest<ConfigRequestRow[]>("/config-requests", { token }),
        apiRequest<PublishedViewsResult>(`/views${viewsQs}`, { token }),
      ]);

      setFields(schema.fields);
      setVersions(vers);
      setRequests(reqs);

      const existingSections = views.formLayouts[0]?.sections ?? [];
      setFormSections(
        existingSections.length > 0
          ? existingSections.map((s) => ({ title: s.title, fieldKeysText: s.fieldKeys.join(", ") }))
          : [{ title: "Custom Details", fieldKeysText: schema.fields.filter((f) => !f.isArchived).map((f) => f.stableFieldKey).join(", ") }],
      );

      const rawCols = views.tableViews[0]?.columns ?? [];
      if (rawCols.length > 0) {
        setTableCols(
          rawCols.map((c, idx) =>
            typeof c === "string"
              ? { key: c, label: c, visible: true, order: idx }
              : { key: c.key, label: c.label || c.key, visible: c.visible !== false, order: c.order ?? idx },
          ),
        );
      } else {
        setTableCols(
          schema.fields.filter((f) => !f.isArchived).map((f, idx) => ({
            key: f.stableFieldKey,
            label: f.label,
            visible: true,
            order: idx,
          })),
        );
      }
      const existingSort = views.tableViews[0]?.defaultSort;
      if (existingSort?.key) setSortKey(existingSort.key);
      if (existingSort?.direction === "asc" || existingSort?.direction === "desc") setSortDir(existingSort.direction);

      const matchingDash = views.dashboardLayouts.find((d) => (d.targetRole ?? "") === dashTargetRole) ?? views.dashboardLayouts[0];
      if (matchingDash?.widgets?.length) {
        setDashWidgets(
          matchingDash.widgets.map((w, idx) => ({
            widgetKey: w.widgetKey ?? w.key ?? "bills_due",
            title: w.title,
            visible: w.visible ?? w.enabled ?? true,
            order: w.order ?? idx,
          })),
        );
      } else {
        setDashWidgets(DEFAULT_DASHBOARD_WIDGETS);
      }

      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [token, targetOrgId, moduleKey, dashTargetRole]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadPreview = useCallback(async () => {
    try {
      const effectiveOrg = targetOrgId || orgs[0]?.id || "";
      const params = new URLSearchParams();
      if (effectiveOrg) params.set("organizationId", effectiveOrg);
      params.set("role", previewRole);
      if (previewLocationId) params.set("locationId", previewLocationId);
      const res = await apiRequest<{ fields: EffectiveFieldDefinition[] }>(`/modules/${moduleKey}/schema?${params.toString()}`, { token });
      setPreviewFields(res.fields);
    } catch {
      setPreviewFields([]);
    }
  }, [token, targetOrgId, orgs, moduleKey, previewRole, previewLocationId]);

  useEffect(() => {
    if (section === "preview") void loadPreview();
  }, [section, loadPreview]);

  async function handleAddField(e: React.FormEvent) {
    e.preventDefault();
    setMessage("");
    setError("");
    try {
      await apiRequest("/fields", {
        token,
        method: "POST",
        body: {
          stableFieldKey: newKey,
          moduleKey,
          scopeType: targetOrgId ? "organization" : "platform",
          organizationId: targetOrgId || null,
          label: newLabel,
          fieldType: newType,
          required: newRequired,
        },
      });
      setNewKey("fld_");
      setNewLabel("");
      setNewRequired(false);
      setMessage("Draft custom field created. Click Publish Drafts to make it live.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function updateField(field: EffectiveFieldDefinition, patch: Record<string, unknown>) {
    setError("");
    setMessage("");
    try {
      await apiRequest(`/fields/${field.id}`, { token, method: "PATCH", body: patch });
      setMessage(`Updated field ${field.stableFieldKey}. Publish Drafts when ready.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function savePermissions(field: EffectiveFieldDefinition) {
    await updateField(field, {
      permissions: [{ role: permRole, ...permFlags }],
    });
    setEditingPermFieldId(null);
  }

  async function handlePublish() {
    setError("");
    setMessage("");
    try {
      await apiRequest(`/config/${moduleKey}/publish`, {
        token,
        method: "POST",
        body: { organizationId: targetOrgId || null },
      });
      setMessage("Published active configuration version.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRollback(versionId: string) {
    setError("");
    setMessage("");
    try {
      await apiRequest(`/config/${versionId}/rollback`, { token, method: "POST", body: {} });
      setMessage("Rolled back configuration version.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveFormLayout(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setMessage("");
    try {
      await apiRequest("/views/form", {
        token,
        method: "PUT",
        body: {
          organizationId: targetOrgId || null,
          moduleKey,
          name: "default",
          sections: formSections
            .filter((s) => s.title.trim())
            .map((s) => ({
              title: s.title.trim(),
              fieldKeys: s.fieldKeysText
                .split(",")
                .map((k) => k.trim())
                .filter(Boolean),
            })),
        },
      });
      setMessage("Saved & published Form Layout sections.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveTableView(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setMessage("");
    try {
      await apiRequest("/views/table", {
        token,
        method: "PUT",
        body: {
          organizationId: targetOrgId || null,
          moduleKey,
          name: "default",
          columns: tableCols.map((c, idx) => ({ ...c, order: Number(c.order ?? idx) })),
          defaultSort: sortKey ? { key: sortKey, direction: sortDir } : undefined,
        },
      });
      setMessage("Saved & published Table View columns.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveDashboardLayout(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setMessage("");
    try {
      await apiRequest("/dashboard/layout", {
        token,
        method: "PUT",
        body: {
          organizationId: targetOrgId || null,
          targetRole: dashTargetRole ? (dashTargetRole as OrgRole) : null,
          name: dashTargetRole ? `role_${dashTargetRole}` : "default",
          widgets: dashWidgets.map((w, idx) => ({ ...w, order: Number(w.order ?? idx) })),
        },
      });
      setMessage("Saved & published Dashboard Layout.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function resolveRequest(id: string, status: "under_review" | "approved" | "rejected" | "published") {
    setError("");
    setMessage("");
    try {
      await apiRequest(`/config-requests/${id}`, {
        token,
        method: "PATCH",
        body: { status, resolutionNote: resolutionNotes[id] || `Marked ${status} in Founder Studio` },
      });
      setMessage(`Request marked ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Founder Studio — Live App Builder</h1>
          <p className="page-subtitle">Configure fields, form sections, table columns, Today widgets, and role permissions.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => void handlePublish()}>
          Publish Drafts ({moduleKey})
        </button>
      </div>

      {message && <div className="alert-banner">{message}</div>}
      {error && <div role="alert" className="alert-banner error">{error}</div>}

      <div className="card">
        <div className="form-grid">
          <label>
            Target Organization
            <select value={targetOrgId} onChange={(e) => setTargetOrgId(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.slug})
                </option>
              ))}
            </select>
          </label>
          <label>
            Module
            <select value={moduleKey} onChange={(e) => setModuleKey(e.target.value)}>
              {MODULE_OPTIONS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label} ({m.key})
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="tabs" style={{ marginTop: "0.75rem" }}>
          <button type="button" className={section === "fields" ? "active" : ""} onClick={() => setSection("fields")}>
            Fields &amp; Permissions ({fields.length})
          </button>
          <button type="button" className={section === "form" ? "active" : ""} onClick={() => setSection("form")}>
            Form Sections
          </button>
          <button type="button" className={section === "table" ? "active" : ""} onClick={() => setSection("table")}>
            Table Columns
          </button>
          <button type="button" className={section === "dashboard" ? "active" : ""} onClick={() => setSection("dashboard")}>
            Today Widgets
          </button>
          <button type="button" className={section === "preview" ? "active" : ""} onClick={() => setSection("preview")}>
            Role &amp; Store Preview
          </button>
          <button type="button" className={section === "requests" ? "active" : ""} onClick={() => setSection("requests")}>
            Owner Requests ({requests.filter((r) => r.status === "submitted").length})
          </button>
        </div>
      </div>

      {section === "fields" && (
        <>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Create Custom Field</h3>
            <form onSubmit={handleAddField} className="form-grid">
              <label>
                Field Key (<code>fld_*</code>)
                <input value={newKey} onChange={(e) => setNewKey(e.target.value)} required pattern="^fld_[a-z][a-z0-9_]{1,48}$" />
              </label>
              <label>
                Display Label
                <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} required placeholder="Rack Terminal ID" />
              </label>
              <label>
                Type
                <select value={newType} onChange={(e) => setNewType(e.target.value)}>
                  <option value="text">Text</option>
                  <option value="long_text">Long Text</option>
                  <option value="decimal">Decimal</option>
                  <option value="integer">Integer</option>
                  <option value="currency">Currency</option>
                  <option value="date">Date</option>
                  <option value="boolean">Yes / No</option>
                  <option value="select">Select</option>
                </select>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", marginTop: "1.35rem" }}>
                <input type="checkbox" checked={newRequired} onChange={(e) => setNewRequired(e.target.checked)} style={{ width: "auto" }} />
                Required Field
              </label>
              <button type="submit" className="btn btn-primary" style={{ alignSelf: "end" }}>
                Save Draft Field
              </button>
            </form>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Effective Fields &amp; Role Access</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Label</th>
                    <th>Type</th>
                    <th>Order</th>
                    <th>Required</th>
                    <th>State</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f) => (
                    <tr key={f.id}>
                      <td><code>{f.stableFieldKey}</code></td>
                      <td>
                        <input
                          value={fieldLabels[f.id] ?? f.label}
                          onChange={(e) => setFieldLabels((prev) => ({ ...prev, [f.id]: e.target.value }))}
                          aria-label={`Label for ${f.stableFieldKey}`}
                        />
                      </td>
                      <td>{f.fieldType}</td>
                      <td>
                        <input
                          type="number"
                          style={{ width: "70px" }}
                          value={fieldOrders[f.id] ?? f.displayOrder}
                          onChange={(e) => setFieldOrders((prev) => ({ ...prev, [f.id]: Number(e.target.value) }))}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={f.required}
                          onChange={(e) => void updateField(f, { required: e.target.checked })}
                          style={{ width: "auto" }}
                        />
                      </td>
                      <td>
                        <span className={`badge ${f.isArchived ? "badge-high" : "badge-low"}`}>
                          {f.isArchived ? "archived" : `v${f.version}`}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              void updateField(f, {
                                label: fieldLabels[f.id] ?? f.label,
                                displayOrder: fieldOrders[f.id] ?? f.displayOrder,
                              })
                            }
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setEditingPermFieldId(editingPermFieldId === f.id ? null : f.id)}
                          >
                            Roles
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void updateField(f, { isArchived: !f.isArchived })}
                          >
                            {f.isArchived ? "Restore" : "Archive"}
                          </button>
                        </div>
                        {editingPermFieldId === f.id && (
                          <div className="inline-edit-box" style={{ minWidth: "240px" }}>
                            <label>
                              Role
                              <select value={permRole} onChange={(e) => setPermRole(e.target.value as OrgRole)}>
                                {STUDIO_ROLES.map((r) => (
                                  <option key={r} value={r}>{r}</option>
                                ))}
                              </select>
                            </label>
                            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", margin: "0.45rem 0", fontSize: "0.8rem" }}>
                              <label><input type="checkbox" style={{ width: "auto" }} checked={permFlags.canView} onChange={(e) => setPermFlags((p) => ({ ...p, canView: e.target.checked }))} /> View</label>
                              <label><input type="checkbox" style={{ width: "auto" }} checked={permFlags.canEdit} onChange={(e) => setPermFlags((p) => ({ ...p, canEdit: e.target.checked }))} /> Edit</label>
                              <label><input type="checkbox" style={{ width: "auto" }} checked={permFlags.canExport} onChange={(e) => setPermFlags((p) => ({ ...p, canExport: e.target.checked }))} /> Export</label>
                              <label><input type="checkbox" style={{ width: "auto" }} checked={permFlags.canAiAccess} onChange={(e) => setPermFlags((p) => ({ ...p, canAiAccess: e.target.checked }))} /> AI</label>
                            </div>
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => void savePermissions(f)}>
                              Apply Role Access
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {fields.length === 0 && (
                    <tr><td colSpan={7} className="muted-cell">No custom fields defined for this module yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Version History &amp; Rollback</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Published At</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version}</td>
                      <td><span className={`badge ${v.status === "published" ? "badge-low" : "badge-medium"}`}>{v.status}</span></td>
                      <td>{v.publishedAt ? new Date(v.publishedAt).toLocaleString() : "-"}</td>
                      <td>
                        <button type="button" className="btn btn-sm" onClick={() => void handleRollback(v.id)}>
                          Rollback
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {section === "form" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Form Layout Sections ({moduleKey})</h3>
          <p className="page-subtitle" style={{ marginBottom: "0.75rem" }}>
            Group custom fields into sections shown inside module modals and edit forms.
          </p>
          <form onSubmit={saveFormLayout}>
            {formSections.map((sec, idx) => (
              <div key={idx} className="form-grid" style={{ marginBottom: "0.65rem", padding: "0.65rem", border: "1px solid var(--border)", borderRadius: "10px" }}>
                <label>
                  Section Title
                  <input
                    value={sec.title}
                    onChange={(e) =>
                      setFormSections((prev) => prev.map((s, i) => (i === idx ? { ...s, title: e.target.value } : s)))
                    }
                    required
                  />
                </label>
                <label>
                  Field Keys (comma-separated, e.g. fld_rack_terminal_id)
                  <input
                    value={sec.fieldKeysText}
                    onChange={(e) =>
                      setFormSections((prev) => prev.map((s, i) => (i === idx ? { ...s, fieldKeysText: e.target.value } : s)))
                    }
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ alignSelf: "end" }}
                  onClick={() => setFormSections((prev) => prev.filter((_, i) => i !== idx))}
                >
                  Remove Section
                </button>
              </div>
            ))}
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFormSections((prev) => [...prev, { title: "Additional Fields", fieldKeysText: "" }])}
              >
                + Add Section
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                Save &amp; Publish Form Layout
              </button>
            </div>
          </form>
        </div>
      )}

      {section === "table" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Table View Columns &amp; Default Sort ({moduleKey})</h3>
          <form onSubmit={saveTableView}>
            <div className="form-grid" style={{ marginBottom: "0.75rem" }}>
              <label>
                Default Sort Field
                <input value={sortKey} onChange={(e) => setSortKey(e.target.value)} placeholder="createdAt" />
              </label>
              <label>
                Sort Direction
                <select value={sortDir} onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}>
                  <option value="desc">Newest / Descending</option>
                  <option value="asc">Oldest / Ascending</option>
                </select>
              </label>
            </div>

            <div className="table-wrap" style={{ marginBottom: "0.75rem" }}>
              <table>
                <thead>
                  <tr>
                    <th>Column Key</th>
                    <th>Header Label</th>
                    <th>Order</th>
                    <th>Visible</th>
                  </tr>
                </thead>
                <tbody>
                  {tableCols.map((c, idx) => (
                    <tr key={`${c.key}-${idx}`}>
                      <td>
                        <input
                          value={c.key}
                          onChange={(e) =>
                            setTableCols((prev) => prev.map((col, i) => (i === idx ? { ...col, key: e.target.value } : col)))
                          }
                        />
                      </td>
                      <td>
                        <input
                          value={c.label}
                          onChange={(e) =>
                            setTableCols((prev) => prev.map((col, i) => (i === idx ? { ...col, label: e.target.value } : col)))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          style={{ width: "70px" }}
                          value={c.order}
                          onChange={(e) =>
                            setTableCols((prev) => prev.map((col, i) => (i === idx ? { ...col, order: Number(e.target.value) } : col)))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: "auto" }}
                          checked={c.visible}
                          onChange={(e) =>
                            setTableCols((prev) => prev.map((col, i) => (i === idx ? { ...col, visible: e.target.checked } : col)))
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setTableCols((prev) => [...prev, { key: "fld_new", label: "Custom Column", visible: true, order: prev.length }])
                }
              >
                + Add Column
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                Save &amp; Publish Table View
              </button>
            </div>
          </form>
        </div>
      )}

      {section === "dashboard" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Today Dashboard Widgets</h3>
          <form onSubmit={saveDashboardLayout}>
            <label style={{ maxWidth: "320px", display: "block", marginBottom: "0.75rem" }}>
              Target Role Scope (optional)
              <select value={dashTargetRole} onChange={(e) => setDashTargetRole(e.target.value)}>
                <option value="">All Roles (Org Default)</option>
                {STUDIO_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
            <div className="table-wrap" style={{ marginBottom: "0.75rem" }}>
              <table>
                <thead>
                  <tr>
                    <th>Widget Key</th>
                    <th>Card Title</th>
                    <th>Order</th>
                    <th>Visible on Today</th>
                  </tr>
                </thead>
                <tbody>
                  {dashWidgets.map((w, idx) => (
                    <tr key={w.widgetKey}>
                      <td><code>{w.widgetKey}</code></td>
                      <td>
                        <input
                          value={w.title}
                          onChange={(e) =>
                            setDashWidgets((prev) => prev.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item)))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          style={{ width: "70px" }}
                          value={w.order}
                          onChange={(e) =>
                            setDashWidgets((prev) => prev.map((item, i) => (i === idx ? { ...item, order: Number(e.target.value) } : item)))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: "auto" }}
                          checked={w.visible}
                          onChange={(e) =>
                            setDashWidgets((prev) => prev.map((item, i) => (i === idx ? { ...item, visible: e.target.checked } : item)))
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="submit" className="btn btn-primary btn-sm">
              Save &amp; Publish Today Widgets
            </button>
          </form>
        </div>
      )}

      {section === "preview" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Effective Schema Preview by Role &amp; Store</h3>
          <div className="form-grid" style={{ marginBottom: "0.75rem" }}>
            <label>
              Preview Role
              <select value={previewRole} onChange={(e) => setPreviewRole(e.target.value as OrgRole)}>
                {STUDIO_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              Preview Store (optional)
              <select value={previewLocationId} onChange={(e) => setPreviewLocationId(e.target.value)}>
                <option value="">Organization Default (All Stores)</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.code} — {l.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Field Key</th>
                  <th>Label</th>
                  <th>Required</th>
                  <th>View</th>
                  <th>Edit</th>
                  <th>Export</th>
                  <th>AI Read</th>
                </tr>
              </thead>
              <tbody>
                {previewFields.map((pf) => (
                  <tr key={pf.id}>
                    <td><code>{pf.stableFieldKey}</code></td>
                    <td>{pf.label}</td>
                    <td>{pf.required ? "Required" : "Optional"}</td>
                    <td>{pf.permissions.canView ? "Yes" : "No"}</td>
                    <td>{pf.permissions.canEdit ? "Yes" : "No"}</td>
                    <td>{pf.permissions.canExport ? "Yes" : "No"}</td>
                    <td>{pf.permissions.canAiAccess ? "Yes" : "No"}</td>
                  </tr>
                ))}
                {previewFields.length === 0 && (
                  <tr><td colSpan={7} className="muted-cell">No published visible fields for this role &amp; store combination.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === "requests" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Customer Configuration Requests</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Module</th>
                  <th>Request</th>
                  <th>Status</th>
                  <th>Resolution Note</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.moduleKey}</code></td>
                    <td>{r.title}</td>
                    <td><span className={`badge ${r.status === "published" || r.status === "approved" ? "badge-low" : r.status === "rejected" ? "badge-high" : "badge-medium"}`}>{r.status}</span></td>
                    <td>
                      <input
                        placeholder={r.resolutionNote || "Founder resolution note..."}
                        value={resolutionNotes[r.id] ?? ""}
                        onChange={(e) => setResolutionNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      />
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-sm" onClick={() => void resolveRequest(r.id, "approved")}>
                          Approve
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void resolveRequest(r.id, "published")}>
                          Mark Published
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void resolveRequest(r.id, "rejected")}>
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {requests.length === 0 && (
                  <tr><td colSpan={5} className="muted-cell">No owner customization requests submitted yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
