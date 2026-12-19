import { useCallback, useEffect, useState } from "react";
import type { EffectiveFieldDefinition } from "@businessos/shared";
import { apiRequest, errorText } from "../api.ts";
import { DynamicCustomFields } from "./DynamicCustomFields.tsx";

export interface PublishedFormSection {
  title: string;
  fieldKeys: string[];
}

export interface PublishedTableColumn {
  key: string;
  label?: string;
  visible?: boolean;
  order?: number;
}

export interface PublishedDashboardWidget {
  key?: string;
  widgetKey?: string;
  title: string;
  enabled?: boolean;
  visible?: boolean;
  order?: number;
}

export interface PublishedViewsResult {
  tableViews: Array<{
    id: string;
    moduleKey: string;
    name: string;
    columns: Array<string | PublishedTableColumn>;
    defaultSort?: { key?: string; dir?: string; direction?: string } | null;
  }>;
  formLayouts: Array<{ id: string; moduleKey: string; name: string; sections: PublishedFormSection[] }>;
  dashboardLayouts: Array<{ id: string; targetRole?: string | null; name: string; widgets: PublishedDashboardWidget[] }>;
}

export function useModuleMetadata(token: string, moduleKey: string, locationId?: string) {
  const [fields, setFields] = useState<EffectiveFieldDefinition[]>([]);
  const [sections, setSections] = useState<PublishedFormSection[]>([]);
  const [tableColumns, setTableColumns] = useState<string[]>([]);

  const reload = useCallback(async () => {
    try {
      const schemaQs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : "";
      const [schemaRes, viewsRes] = await Promise.all([
        apiRequest<{ fields: EffectiveFieldDefinition[] }>(`/modules/${moduleKey}/schema${schemaQs}`, { token }),
        apiRequest<PublishedViewsResult>(`/views?moduleKey=${encodeURIComponent(moduleKey)}`, { token }),
      ]);
      setFields(schemaRes.fields);
      setSections(viewsRes.formLayouts[0]?.sections ?? []);
      const rawCols = viewsRes.tableViews[0]?.columns ?? [];
      const normalizedCols = rawCols
        .map((c, idx) => (typeof c === "string" ? { key: c, visible: true, order: idx } : { key: c.key, visible: c.visible !== false, order: c.order ?? idx }))
        .filter((c) => c.visible)
        .sort((a, b) => a.order - b.order)
        .map((c) => c.key);
      setTableColumns(normalizedCols);
    } catch {
      // Ignore optional metadata fetch failure safely
    }
  }, [token, moduleKey, locationId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { fields, sections, tableColumns, reload };
}

export function ConfiguredCustomFieldSections({
  fields,
  sections,
  values,
  onChange,
}: {
  fields: EffectiveFieldDefinition[];
  sections: PublishedFormSection[];
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  if (fields.length === 0) return null;

  if (sections.length === 0) {
    return <DynamicCustomFields fields={fields} values={values} onChange={onChange} />;
  }

  const assignedKeys = new Set(sections.flatMap((s) => s.fieldKeys));
  const unassignedFields = fields.filter((f) => !assignedKeys.has(f.stableFieldKey));

  return (
    <div style={{ display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
      {sections.map((sec, idx) => {
        const sectionFields = fields.filter((f) => sec.fieldKeys.includes(f.stableFieldKey));
        if (sectionFields.length === 0) return null;
        return (
          <div key={idx} className="inline-edit-box" style={{ marginTop: 0 }}>
            <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--muted)", marginBottom: "0.35rem" }}>
              {sec.title}
            </div>
            <DynamicCustomFields fields={sectionFields} values={values} onChange={onChange} />
          </div>
        );
      })}
      {unassignedFields.length > 0 && (
        <DynamicCustomFields fields={unassignedFields} values={values} onChange={onChange} />
      )}
    </div>
  );
}

export function InlineConfigRequestWidget({ token, moduleKey }: { token: string; moduleKey: string }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sentMsg, setSentMsg] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    if (trimmed.length < 3) {
      setError("Describe the field you need (at least 3 characters).");
      return;
    }
    setBusy(true);
    setError("");
    setSentMsg("");
    try {
      await apiRequest("/config-requests", {
        token,
        method: "POST",
        body: { moduleKey, requestType: "new_field", title: trimmed, details: { moduleKey } },
      });
      setTitle("");
      setOpen(false);
      setSentMsg("Sent. The admin sees it under Customize.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: "0.35rem" }}>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          setOpen((v) => !v);
          setError("");
        }}
      >
        {open ? "Cancel" : "Ask for a new field"}
      </button>
      {sentMsg && <span style={{ fontSize: "0.74rem", color: "var(--ok)" }}>{sentMsg}</span>}
      {error && (
        <span role="alert" style={{ fontSize: "0.74rem", color: "var(--danger-text)" }}>
          {error}
        </span>
      )}
      {open && (
        <form onSubmit={submit} className="inline-edit-box" style={{ display: "flex", gap: "0.4rem", marginTop: 0 }}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Which field or column do you need?"
            disabled={busy}
            required
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? "Sending..." : "Send"}
          </button>
        </form>
      )}
    </div>
  );
}
