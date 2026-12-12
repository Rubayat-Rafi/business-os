import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api.ts";

interface Shift {
  id: string;
  locationId: string;
  employeeId?: string;
  scheduledStartUtc: string;
  scheduledEndUtc: string;
  notes?: string | null;
  employee: { fullName: string };
  location: { name: string };
}

function toLocalDateTimeValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ScheduleView({
  token,
  locations,
  employees,
  selectedLocationId,
  canManage,
}: {
  token: string;
  locations: Array<{ id: string; name: string }>;
  employees: Array<{ id: string; fullName: string }>;
  selectedLocationId: string;
  canManage: boolean;
}) {
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const [editLocId, setEditLocId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setShifts(await apiRequest<Shift[]>("/workforce/shifts", { token }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError("");
    try {
      await apiRequest("/workforce/shifts", {
        token,
        method: "POST",
        body: {
          employeeId: data.get("employee"),
          locationId: data.get("location"),
          scheduledStartUtc: new Date(String(data.get("start"))).toISOString(),
          scheduledEndUtc: new Date(String(data.get("end"))).toISOString(),
        },
      });
      form.reset();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(id: string) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/workforce/shifts/${id}`, {
        token,
        method: "PATCH",
        body: {
          locationId: editLocId,
          scheduledStartUtc: new Date(editStart).toISOString(),
          scheduledEndUtc: new Date(editEnd).toISOString(),
          reason: "Updated shift schedule",
        },
      });
      setEditingShiftId(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function cancelShift(id: string) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/workforce/shifts/${id}/cancel`, {
        token,
        method: "POST",
        body: { reason: "Canceled by manager" },
      });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const visible = shifts.filter((shift) => !selectedLocationId || shift.locationId === selectedLocationId);

  return (
    <section className="card">
      <h3 className="card-title">Published Shift Schedule ({visible.length})</h3>
      <p style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "-0.35rem" }}>
        Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}.
      </p>
      {error && <div className="alert-banner error" role="alert">{error}</div>}

      {canManage && (
        <form onSubmit={save} className="form-grid" style={{ marginBottom: "0.9rem" }}>
          <label>
            Employee
            <select name="employee" required>
              {employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.fullName}</option>)}
            </select>
          </label>
          <label>
            Store
            <select name="location" required defaultValue={selectedLocationId || locations[0]?.id}>
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          <label>Start<input type="datetime-local" name="start" required /></label>
          <label>End<input type="datetime-local" name="end" required /></label>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Publish Shift</button>
        </form>
      )}

      {visible.length === 0 ? (
        <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.86rem" }}>No shifts published yet.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Store</th>
                <th>Start</th>
                <th>End</th>
                {canManage && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((shift) => (
                <tr key={shift.id}>
                  <td>
                    <strong>{shift.employee.fullName}</strong>
                    {editingShiftId === shift.id && (
                      <div className="inline-edit-box">
                        <div className="form-grid">
                          <label>
                            Store
                            <select value={editLocId} onChange={(e) => setEditLocId(e.target.value)}>
                              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                            </select>
                          </label>
                          <label>Start<input type="datetime-local" value={editStart} onChange={(e) => setEditStart(e.target.value)} /></label>
                          <label>End<input type="datetime-local" value={editEnd} onChange={(e) => setEditEnd(e.target.value)} /></label>
                        </div>
                        <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.5rem" }}>
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void saveEdit(shift.id)}>Save</button>
                          <button type="button" className="btn btn-sm" onClick={() => setEditingShiftId(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </td>
                  <td>{shift.location.name}</td>
                  <td className="tabular">{new Date(shift.scheduledStartUtc).toLocaleString()}</td>
                  <td className="tabular">{new Date(shift.scheduledEndUtc).toLocaleString()}</td>
                  {canManage && (
                    <td style={{ display: "flex", gap: "0.35rem" }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setEditingShiftId(shift.id);
                          setEditLocId(shift.locationId);
                          setEditStart(toLocalDateTimeValue(shift.scheduledStartUtc));
                          setEditEnd(toLocalDateTimeValue(shift.scheduledEndUtc));
                        }}
                      >
                        Edit
                      </button>
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancelShift(shift.id)}>
                        Cancel Shift
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
