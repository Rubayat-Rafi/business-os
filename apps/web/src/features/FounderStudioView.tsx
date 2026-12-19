import { useCallback, useEffect, useState } from "react";
import type { EffectiveFieldDefinition, OrgRole } from "@businessos/shared";
import { apiRequest } from "../api.ts";
import type { PublishedViewsResult } from "../components/MetadataRenderer.tsx";
import { TableSkeleton } from "../components/ui.tsx";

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
  { key: "fuel_delivery", label: "Fuel" },
  { key: "document", label: "Bills and renewals" },
  { key: "inventory_product", label: "Inventory" },
  { key: "workforce_employee", label: "Workforce" },
];

const DEFAULT_DASHBOARD_WIDGETS = [
  { widgetKey: "bills_due", title: "Bills due", visible: true, order: 0 },
  { widgetKey: "fuel_checks", title: "Fuel checks", visible: true, order: 1 },
  { widgetKey: "recovered_credit", title: "Credit recovered", visible: true, order: 2 },
  { widgetKey: "low_stock", title: "Low stock", visible: true, order: 3 },
  { widgetKey: "on_duty", title: "Working now", visible: true, order: 4 },
];

export function FounderStudioView({ token }: { token: string }) {
  const [section, setSection] = useState<StudioSection>("fields");
  const [orgs, setOrgs] = useState<OrgOption[]>([]);
  const [orgsLoaded, setOrgsLoaded] = useState(false);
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
    { title: "Extra details", fieldKeysText: "" },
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
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<OrgOption[]>("/organizations", { token }),
      apiRequest<LocationOption[]>("/locations", { token }).catch(() => [] as LocationOption[]),
    ])
      .then(([orgList, locList]) => {
        if (!active) return;
        setOrgs(orgList);
        setLocations(locList);
        setTargetOrgId((cur) => cur || orgList[0]?.id || "");
        setOrgsLoaded(true);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const load = useCallback(async () => {
    if (!orgsLoaded) return;
    try {
      const effectiveOrg = targetOrgId;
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
          : [{ title: "Extra details", fieldKeysText: schema.fields.filter((f) => !f.isArchived).map((f) => f.stableFieldKey).join(", ") }],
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
    } finally {
      setLoading(false);
    }
  }, [token, orgsLoaded, targetOrgId, moduleKey, dashTargetRole]);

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
      setMessage("Field added as a draft. Press Publish changes to show it to users.");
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
      setMessage(`Field ${field.stableFieldKey} changed. Press Publish changes to show it to users.`);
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
      setMessage("Published. Users see the new setup now.");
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
      setMessage("Went back to the earlier version.");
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
      setMessage("Form sections saved and published.");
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
      setMessage("Table columns saved and published.");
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
      setMessage("Today tiles saved and published.");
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
          <h1 className="page-title">Customize</h1>
          <p className="page-subtitle">Fields, form sections, table columns, Today tiles, and who can see each field. Changes reach users only after you publish.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => void handlePublish()}>
            Publish changes
          </button>
        </div>
      </div>

      {message && <div className="alert-banner">{message}</div>}
      {error && <div role="alert" className="alert-banner error">{error}</div>}

      <div className="card">
        <div className="form-grid">
          <label>
            Company
            <select value={targetOrgId} onChange={(e) => setTargetOrgId(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.slug})
                </option>
              ))}
            </select>
          </label>
          <label>
            Page
            <select value={moduleKey} onChange={(e) => setModuleKey(e.target.value)}>
              {MODULE_OPTIONS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="tabs" style={{ marginTop: "0.75rem" }}>
          <button type="button" className={section === "fields" ? "active" : ""} onClick={() => setSection("fields")}>
            Fields and access ({fields.length})
          </button>
          <button type="button" className={section === "form" ? "active" : ""} onClick={() => setSection("form")}>
            Form sections
          </button>
          <button type="button" className={section === "table" ? "active" : ""} onClick={() => setSection("table")}>
            Table columns
          </button>
          <button type="button" className={section === "dashboard" ? "active" : ""} onClick={() => setSection("dashboard")}>
            Today tiles
          </button>
          <button type="button" className={section === "preview" ? "active" : ""} onClick={() => setSection("preview")}>
            Preview by role
          </button>
          <button type="button" className={section === "requests" ? "active" : ""} onClick={() => setSection("requests")}>
            Requests ({requests.filter((r) => r.status === "submitted").length})
          </button>
        </div>
      </div>

      {section === "fields" && (
        <>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Add a field</h3>
            <form onSubmit={handleAddField} className="form-grid">
              <label>
                <span>Field Key (<code>fld_*</code>)</span>
                <input value={newKey} onChange={(e) => setNewKey(e.target.value)} required pattern="^fld_[a-z][a-z0-9_]{1,48}$" />
              </label>
              <label>
                Label
                <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} required placeholder="Rack Terminal ID" />
              </label>
              <label>
                Type
                <select value={newType} onChange={(e) => setNewType(e.target.value)}>
                  <option value="text">Text</option>
                  <option value="long_text">Long text</option>
                  <option value="decimal">Number with decimals</option>
                  <option value="integer">Whole number</option>
                  <option value="currency">Money</option>
                  <option value="date">Date</option>
                  <option value="boolean">Yes / No</option>
                  <option value="select">Pick from a list</option>
                </select>
              </label>
              <label className="checkbox-label" style={{ minHeight: 39 }}>
                <input type="checkbox" checked={newRequired} onChange={(e) => setNewRequired(e.target.checked)} />
                <span>Required</span>
              </label>
              <button type="submit" className="btn btn-primary" style={{ alignSelf: "end" }}>
                Save as draft
              </button>
            </form>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Fields and who can see them</h3>
            {loading && fields.length === 0 ? (
              <TableSkeleton columns={7} rows={5} />
            ) : (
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
                            <div style={{ display: "flex", gap: "0.65rem", flexWrap: "wrap", margin: "0.55rem 0", fontSize: "0.8rem" }}>
                              <label className="checkbox-label"><input type="checkbox" checked={permFlags.canView} onChange={(e) => setPermFlags((p) => ({ ...p, canView: e.target.checked }))} /> View</label>
                              <label className="checkbox-label"><input type="checkbox" checked={permFlags.canEdit} onChange={(e) => setPermFlags((p) => ({ ...p, canEdit: e.target.checked }))} /> Edit</label>
                              <label className="checkbox-label"><input type="checkbox" checked={permFlags.canExport} onChange={(e) => setPermFlags((p) => ({ ...p, canExport: e.target.checked }))} /> Export</label>
                              <label className="checkbox-label"><input type="checkbox" checked={permFlags.canAiAccess} onChange={(e) => setPermFlags((p) => ({ ...p, canAiAccess: e.target.checked }))} /> AI</label>
                            </div>
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => void savePermissions(f)}>
                              Save access
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {fields.length === 0 && (
                    <tr><td colSpan={7} className="muted-cell">No extra fields on this page yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            )}
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Versions</h3>
            {loading && versions.length === 0 ? (
              <TableSkeleton columns={4} rows={3} />
            ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Published</th>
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
                          Go back to this
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </div>
        </>
      )}

      {section === "form" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Form Layout Sections ({moduleKey})</h3>
          <p className="page-subtitle" style={{ marginBottom: "0.75rem" }}>
            Group the extra fields into sections on the edit forms.
          </p>
          <form onSubmit={saveFormLayout}>
            {formSections.map((sec, idx) => (
              <div key={idx} className="form-grid" style={{ marginBottom: "0.65rem", padding: "0.65rem", border: "1px solid var(--border)", borderRadius: "10px" }}>
                <label>
                  Section title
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
                  Remove section
                </button>
              </div>
            ))}
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFormSections((prev) => [...prev, { title: "More details", fieldKeysText: "" }])}
              >
                Add a section
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                Save and publish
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
                Sort by
                <input value={sortKey} onChange={(e) => setSortKey(e.target.value)} placeholder="createdAt" />
              </label>
              <label>
                Order
                <select value={sortDir} onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}>
                  <option value="desc">Newest first</option>
                  <option value="asc">Oldest first</option>
                </select>
              </label>
            </div>

            <div className="table-wrap" style={{ marginBottom: "0.75rem" }}>
              <table>
                <thead>
                  <tr>
                    <th>Column key</th>
                    <th>Header</th>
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
                  setTableCols((prev) => [...prev, { key: "fld_new", label: "New column", visible: true, order: prev.length }])
                }
              >
                Add a column
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                Save and publish
              </button>
            </div>
          </form>
        </div>
      )}

      {section === "dashboard" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Tiles on Today</h3>
          <form onSubmit={saveDashboardLayout}>
            <label style={{ maxWidth: "320px", display: "block", marginBottom: "0.75rem" }}>
              For which role (optional)
              <select value={dashTargetRole} onChange={(e) => setDashTargetRole(e.target.value)}>
                <option value="">Everyone</option>
                {STUDIO_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
            <div className="table-wrap" style={{ marginBottom: "0.75rem" }}>
              <table>
                <thead>
                  <tr>
                    <th>Tile key</th>
                    <th>Title</th>
                    <th>Order</th>
                    <th>Shown</th>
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
              Save and publish
            </button>
          </form>
        </div>
      )}

      {section === "preview" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>What each role sees</h3>
          <div className="form-grid" style={{ marginBottom: "0.75rem" }}>
            <label>
              Role
              <select value={previewRole} onChange={(e) => setPreviewRole(e.target.value as OrgRole)}>
                {STUDIO_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              Store (optional)
              <select value={previewLocationId} onChange={(e) => setPreviewLocationId(e.target.value)}>
                <option value="">All stores</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Field key</th>
                  <th>Label</th>
                  <th>Required</th>
                  <th>View</th>
                  <th>Edit</th>
                  <th>Export</th>
                  <th>AI reads</th>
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
                  <tr><td colSpan={7} className="muted-cell">This role sees no extra fields at this store.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === "requests" && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Requests from users</h3>
          {loading && requests.length === 0 ? (
            <TableSkeleton columns={5} rows={4} />
          ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Module</th>
                  <th>Request</th>
                  <th>Status</th>
                  <th>Answer</th>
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
                        placeholder={r.resolutionNote || "Answer to the user"}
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
                          Mark done
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void resolveRequest(r.id, "rejected")}>
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {requests.length === 0 && (
                  <tr><td colSpan={5} className="muted-cell">No requests yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      )}
    </div>
  );
}
