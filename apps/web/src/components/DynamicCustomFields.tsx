import type { EffectiveFieldDefinition } from "@businessos/shared";
import { toFieldInputDescriptors } from "@businessos/ui";

export function DynamicCustomFields({
  fields,
  values,
  onChange,
}: {
  fields: EffectiveFieldDefinition[];
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const descriptors = toFieldInputDescriptors(fields);
  if (descriptors.length === 0) return null;

  return (
    <div style={{ marginTop: "0.75rem", paddingTop: "0.75rem", borderTop: "1px dashed var(--border)" }}>
      <div style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--muted)", marginBottom: "0.5rem" }}>
        Published Custom Fields
      </div>
      <div className="form-grid">
        {descriptors.map((d) => {
          const val = values[d.key];
          if (d.inputType === "checkbox") {
            return (
              <label key={d.key} style={{ flexDirection: "row", alignItems: "center", gap: "0.4rem" }}>
                <input
                  type="checkbox"
                  disabled={d.readOnly}
                  checked={Boolean(val)}
                  onChange={(e) => onChange({ ...values, [d.key]: e.target.checked })}
                />
                {d.label}
              </label>
            );
          }
          if (d.inputType === "select" && d.options) {
            return (
              <label key={d.key}>
                {d.label}
                <select
                  disabled={d.readOnly}
                  value={typeof val === "string" ? val : ""}
                  onChange={(e) => onChange({ ...values, [d.key]: e.target.value })}
                >
                  <option value="">Select...</option>
                  {d.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          if (d.inputType === "multi_select") {
            return <label key={d.key}>{d.label}<select multiple disabled={d.readOnly} required={d.required}
              value={Array.isArray(val) ? val.map(String) : []}
              onChange={(event) => onChange({ ...values, [d.key]: Array.from(event.target.selectedOptions, (option) => option.value) })}>
              {d.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select></label>;
          }
          if (d.inputType === "textarea") {
            return <label key={d.key}>{d.label}<textarea disabled={d.readOnly} required={d.required}
              value={String(val ?? "")} onChange={(event) => onChange({ ...values, [d.key]: event.target.value })} /></label>;
          }
          return (
            <label key={d.key}>
              {d.label}
              {d.required ? " *" : ""}
              <input
                type={d.inputType === "number" ? "number" : d.inputType === "date" ? "date" : d.inputType === "datetime-local" ? "datetime-local" : "text"}
                disabled={d.readOnly}
                required={d.required}
                value={val !== undefined && val !== null ? String(val) : ""}
                onChange={(e) =>
                  onChange({
                    ...values,
                    [d.key]: d.inputType === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value,
                  })
                }
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
