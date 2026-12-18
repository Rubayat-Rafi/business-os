import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, X } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { Empty, Sheet, TableSkeleton, shortDate } from "../components/ui.tsx";

interface Shift {
  id: string;
  locationId: string;
  employeeId?: string;
  scheduledStartUtc: string;
  scheduledEndUtc: string;
  notes?: string | null;
  employee: { fullName: string };
  location: { name: string; code?: string };
}

type LocationRow = { id: string; name: string; code?: string };

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function hoursBetween(a: string, b: string): string {
  const h = (Date.parse(b) - Date.parse(a)) / 3_600_000;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
}

export function ScheduleView({
  token,
  locations,
  employees,
  selectedLocationId,
  canManage,
}: {
  token: string;
  locations: LocationRow[];
  employees: Array<{ id: string; fullName: string }>;
  selectedLocationId: string;
  canManage: boolean;
}) {
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [showPast, setShowPast] = useState(false);
  const [sheet, setSheet] = useState<null | { shift: Shift | null }>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setShifts(await apiRequest<Shift[]>("/workforce/shifts", { token }));
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function cancelShift(shift: Shift) {
    if (!window.confirm(`Cancel the shift of ${shift.employee.fullName} on ${shortDate(shift.scheduledStartUtc)}?`)) return;
    setBusy(shift.id);
    setError("");
    try {
      await apiRequest(`/workforce/shifts/${shift.id}/cancel`, { token, method: "POST", body: { reason: "Canceled by manager" } });
      setMessage("Shift canceled.");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  const now = Date.now();
  const inStore = shifts.filter((s) => !selectedLocationId || s.locationId === selectedLocationId);
  const visible = inStore
    .filter((s) => showPast || Date.parse(s.scheduledEndUtc) >= now)
    .sort((a, b) => (showPast ? b.scheduledStartUtc.localeCompare(a.scheduledStartUtc) : a.scheduledStartUtc.localeCompare(b.scheduledStartUtc)));

  return (
    <section className="card flush">
      <div className="card-header">
        <div>
          <h3 className="card-title">{canManage ? "Shifts" : "My shifts"}</h3>
          <p className="card-sub">Times are in {Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " ")}.</p>
        </div>
        <div className="row">
          <label className="row small" style={{ fontWeight: 500 }}>
            <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} style={{ width: "auto" }} />
            Show past shifts
          </label>
          {canManage && (
            <button type="button" className="btn btn-primary btn-sm" disabled={employees.length === 0} onClick={() => setSheet({ shift: null })}>
              <Plus />
              Add a shift
            </button>
          )}
        </div>
      </div>

      {(error || message) && (
        <div style={{ padding: "0.75rem 1rem 0" }}>
          {error && (
            <div className="alert-banner error" role="alert" style={{ margin: 0 }}>
              {error}
            </div>
          )}
          {message && !error && (
            <div className="alert-banner ok" role="status" style={{ margin: 0 }}>
              {message}
            </div>
          )}
        </div>
      )}

      {loading && shifts.length === 0 ? (
        <TableSkeleton columns={canManage ? 6 : 4} rows={5} />
      ) : visible.length === 0 ? (
        <Empty title={showPast ? "No shifts" : "No shifts coming up"}>{canManage ? "Add one with the button above." : "Your manager adds them here."}</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Time</th>
                {canManage && <th>Person</th>}
                <th>Store</th>
                <th className="num">Length</th>
                {canManage && <th />}
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => (
                <tr key={s.id}>
                  <td style={{ fontWeight: 550 }}>
                    {new Date(s.scheduledStartUtc).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
                  </td>
                  <td>
                    {clock(s.scheduledStartUtc)} to {clock(s.scheduledEndUtc)}
                  </td>
                  {canManage && <td>{s.employee.fullName}</td>}
                  <td>{s.location.code ? <span className="store-tag">{s.location.code}</span> : s.location.name}</td>
                  <td className="num">{hoursBetween(s.scheduledStartUtc, s.scheduledEndUtc)}</td>
                  {canManage && (
                    <td className="num">
                      <div className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSheet({ shift: s })}>
                          <Pencil />
                          Edit
                        </button>
                        <button type="button" className="btn btn-sm btn-ghost" disabled={busy === s.id} onClick={() => void cancelShift(s)}>
                          <X />
                          Cancel
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {sheet && (
        <ShiftSheet
          token={token}
          shift={sheet.shift}
          employees={employees}
          locations={locations}
          defaultLocationId={selectedLocationId}
          onClose={() => setSheet(null)}
          onSaved={(msg) => {
            setSheet(null);
            setMessage(msg);
            void load();
          }}
        />
      )}
    </section>
  );
}

function ShiftSheet({
  token,
  shift,
  employees,
  locations,
  defaultLocationId,
  onClose,
  onSaved,
}: {
  token: string;
  shift: Shift | null;
  employees: Array<{ id: string; fullName: string }>;
  locations: LocationRow[];
  defaultLocationId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState(shift?.employeeId ?? employees[0]?.id ?? "");
  const [locationId, setLocationId] = useState(shift?.locationId ?? (defaultLocationId || locations[0]?.id || ""));
  const [start, setStart] = useState(shift ? toLocalInput(shift.scheduledStartUtc) : "");
  const [end, setEnd] = useState(shift ? toLocalInput(shift.scheduledEndUtc) : "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setError("");
    if (!start || !end) return setError("Enter the start and the end.");
    if (Date.parse(end) <= Date.parse(start)) return setError("The end must be after the start.");
    setSaving(true);
    try {
      if (shift) {
        await apiRequest(`/workforce/shifts/${shift.id}`, {
          token,
          method: "PATCH",
          body: {
            locationId,
            scheduledStartUtc: new Date(start).toISOString(),
            scheduledEndUtc: new Date(end).toISOString(),
            reason: "Updated shift schedule",
          },
        });
        onSaved("Shift changed.");
      } else {
        await apiRequest("/workforce/shifts", {
          token,
          method: "POST",
          body: {
            employeeId,
            locationId,
            scheduledStartUtc: new Date(start).toISOString(),
            scheduledEndUtc: new Date(end).toISOString(),
          },
        });
        onSaved("Shift added. The person sees it under My shifts.");
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title={shift ? `Change the shift of ${shift.employee.fullName}` : "Add a shift"}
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
      {!shift && (
        <label>
          Person
          <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.fullName}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Store
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.code ? `${l.code} · ${l.name}` : l.name}
            </option>
          ))}
        </select>
      </label>
      <div className="form-grid">
        <label>
          Starts
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label>
          Ends
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
    </Sheet>
  );
}
