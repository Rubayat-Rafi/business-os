import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api.ts";
import { InlineConfigRequestWidget } from "../components/MetadataRenderer.tsx";
import { ScheduleView } from "./ScheduleView.tsx";

interface EmployeeRow {
  id: string;
  employeeCode: string;
  fullName: string;
  hourlyRate: string | null;
}

interface AttendanceRow {
  id: string;
  eventType: string;
  eventTimeUtc: string;
  isManualCorrection: boolean;
  correctionReason?: string | null;
  employee: { id: string; employeeCode: string; fullName: string };
  location: { id: string; code: string };
}

interface TimesheetRow {
  id: string;
  periodStartUtc: string;
  periodEndUtc: string;
  regularMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
  hasMissedCheckout: boolean;
  status: string;
  employee: { employeeCode: string; fullName: string };
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function formatEventLabel(eventType: string): string {
  if (eventType === "clock_in") return "Clocked In";
  if (eventType === "clock_out") return "Clocked Out";
  if (eventType === "break_start") return "Break Started";
  if (eventType === "break_end") return "Break Ended";
  return eventType;
}

export function WorkforceView({
  token,
  locations,
  selectedLocationId,
  activeRole,
  userDisplayName,
}: {
  token: string;
  locations: Array<{ id: string; code: string; name: string }>;
  selectedLocationId: string;
  activeRole: string | null;
  userDisplayName?: string;
}) {
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [events, setEvents] = useState<AttendanceRow[]>([]);
  const [timesheets, setTimesheets] = useState<TimesheetRow[]>([]);
  const [selectedEmpId, setSelectedEmpId] = useState("");

  // Edit Staff
  const [editingEmpId, setEditingEmpId] = useState<string | null>(null);
  const [editEmpName, setEditEmpName] = useState("");
  const [editEmpRate, setEditEmpRate] = useState("");

  // Fix / Adjust Punch
  const [showFixPunch, setShowFixPunch] = useState(false);
  const [fixType, setFixType] = useState<"clock_in" | "clock_out" | "break_start" | "break_end">("clock_out");
  const [fixTime, setFixTime] = useState("");
  const [fixReason, setFixReason] = useState("Missed checkout resolved by manager");

  // Pay period generator
  const [periodStart, setPeriodStart] = useState(() => new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10));
  const [periodEnd, setPeriodEnd] = useState(() => new Date().toISOString().slice(0, 10));

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const canManage = activeRole !== "employee" && activeRole !== "reviewer_accountant";

  const load = useCallback(async () => {
    try {
      const [emps, evs, tss] = await Promise.all([
        apiRequest<EmployeeRow[]>("/workforce/employees", { token }),
        apiRequest<AttendanceRow[]>("/workforce/attendance/events", { token }),
        apiRequest<TimesheetRow[]>("/workforce/timesheets", { token }),
      ]);
      setEmployees(emps);
      setEvents(evs);
      setTimesheets(tss);
      if (emps[0] && !selectedEmpId) setSelectedEmpId(emps[0].id);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [token, selectedEmpId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function sendClockEvent(eventType: "clock_in" | "break_start" | "break_end" | "clock_out") {
    setError("");
    setMessage("");
    const locId = selectedLocationId || locations[0]?.id;
    if (!locId) return;
    try {
      await apiRequest("/workforce/attendance/events", {
        token,
        method: "POST",
        body: {
          employeeId: selectedEmpId || undefined,
          locationId: locId,
          eventType,
          clientEventId: `web-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        },
      });
      setMessage(`${formatEventLabel(eventType)} saved.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveEmployeeEdit(empId: string) {
    setError("");
    try {
      await apiRequest(`/workforce/employees/${empId}`, {
        token,
        method: "PATCH",
        body: { fullName: editEmpName, hourlyRate: editEmpRate || null },
      });
      setEditingEmpId(null);
      setMessage("Staff profile updated.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function submitPunchCorrection(e: React.FormEvent) {
    e.preventDefault();
    const locId = selectedLocationId || locations[0]?.id;
    const empId = selectedEmpId || employees[0]?.id;
    if (!locId || !empId) return;
    setError("");
    try {
      await apiRequest("/workforce/attendance/correct", {
        token,
        method: "POST",
        body: {
          employeeId: empId,
          locationId: locId,
          eventType: fixType,
          eventTimeUtc: fixTime ? new Date(fixTime).toISOString() : new Date().toISOString(),
          correctionReason: fixReason,
          clientEventId: `corr-${Date.now()}`,
        },
      });
      setShowFixPunch(false);
      setMessage("Attendance correction logged cleanly (original event preserved).");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function generateTimesheet() {
    const empId = selectedEmpId || employees[0]?.id;
    if (!empId) return;
    setError("");
    try {
      await apiRequest("/workforce/timesheets/generate", {
        token,
        method: "POST",
        body: {
          employeeId: empId,
          ...(selectedLocationId ? { locationId: selectedLocationId } : {}),
          periodStartUtc: `${periodStart}T00:00:00.000Z`,
          periodEndUtc: `${periodEnd}T23:59:59.999Z`,
        },
      });
      setMessage("Pay-period timesheet generated.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function approveTimesheet(id: string) {
    try {
      await apiRequest(`/workforce/timesheets/${id}/approve`, { token, method: "POST" });
      setMessage("Timesheet approved.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function exportApprovedCsv() {
    const res = await fetch("/api/v1/workforce/timesheets/export", { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    const blob = new Blob([text], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "approved-timesheets.csv";
    a.click();
  }

  const activeLocation = locations.find((l) => l.id === selectedLocationId) ?? locations[0];
  const latestEvent = events[0];
  const shiftState =
    latestEvent?.eventType === "clock_in" || latestEvent?.eventType === "break_end"
      ? "on"
      : latestEvent?.eventType === "break_start"
        ? "break"
        : "off";
  const shiftLabel = shiftState === "on" ? "On Shift" : shiftState === "break" ? "On Break" : "Off the Clock";

  const totalRegularMin = timesheets.reduce((acc, t) => acc + t.regularMinutes, 0);
  const totalBreakMin = timesheets.reduce((acc, t) => acc + t.breakMinutes, 0);
  const totalOvertimeMin = timesheets.reduce((acc, t) => acc + t.overtimeMinutes, 0);
  const issueTimesheets = timesheets.filter((t) => t.hasMissedCheckout || t.status === "submitted");

  return (
    <div>
      <div className="emp-hero">
        <div>
          <div className="shift-status-pill">
            <span className={`status-dot ${shiftState}`} />
            <span>{shiftLabel}</span>
            {activeLocation && <span style={{ opacity: 0.75 }}>· {activeLocation.code}</span>}
          </div>
          <h1 style={{ margin: "0.75rem 0 0.25rem", fontSize: "1.55rem", letterSpacing: "-0.02em" }}>
            {activeRole === "employee"
              ? `Hi, ${userDisplayName ?? employees[0]?.fullName ?? "Team Member"}`
              : "Workforce, Scheduling & Payroll"}
          </h1>
          <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.875rem" }}>
            {activeLocation ? `Store: ${activeLocation.name}` : "Pick a store location to clock in or manage shifts."}
          </p>
        </div>

        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.08em", color: "#94a3b8" }}>Today</div>
          <div style={{ fontSize: "1.05rem", fontWeight: 700, marginTop: "0.15rem" }}>
            {new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
          </div>
          {canManage && (
            <div style={{ marginTop: "0.5rem" }}>
              <InlineConfigRequestWidget token={token} moduleKey="workforce_employee" />
            </div>
          )}
        </div>
      </div>

      {message && <div className="alert-banner">{message}</div>}
      {error && <div role="alert" className="alert-banner error">{error}</div>}

      <div className="card">
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", marginBottom: "0.9rem" }}>
          <div>
            <h3 className="card-title" style={{ margin: 0 }}>Time Clock</h3>
            <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>Record clock-in, breaks, or clock-out</div>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
            {employees.length > 0 && canManage && (
              <select aria-label="Employee Selector" value={selectedEmpId} onChange={(e) => setSelectedEmpId(e.target.value)}>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.fullName}</option>)}
              </select>
            )}
            {canManage && (
              <button type="button" className="btn btn-sm" onClick={() => setShowFixPunch((v) => !v)}>
                {showFixPunch ? "Cancel Fix" : "Fix / Correct Punch"}
              </button>
            )}
          </div>
        </div>

        <div className="clock-action-grid">
          <button type="button" className="clock-action-btn clock-in" onClick={() => void sendClockEvent("clock_in")}>Clock In</button>
          <button type="button" className="clock-action-btn" onClick={() => void sendClockEvent("break_start")}>Start Break</button>
          <button type="button" className="clock-action-btn" onClick={() => void sendClockEvent("break_end")}>End Break</button>
          <button type="button" className="clock-action-btn clock-out" onClick={() => void sendClockEvent("clock_out")}>Clock Out</button>
        </div>

        {showFixPunch && canManage && (
          <form onSubmit={submitPunchCorrection} className="inline-edit-box" style={{ marginTop: "0.85rem" }}>
            <div className="form-grid">
              <label>
                Punch Type
                <select value={fixType} onChange={(e) => setFixType(e.target.value as typeof fixType)}>
                  <option value="clock_in">Clock In</option>
                  <option value="break_start">Start Break</option>
                  <option value="break_end">End Break</option>
                  <option value="clock_out">Clock Out</option>
                </select>
              </label>
              <label>Time<input type="datetime-local" value={fixTime} onChange={(e) => setFixTime(e.target.value)} /></label>
              <label>Reason<input value={fixReason} onChange={(e) => setFixReason(e.target.value)} required /></label>
              <button type="submit" className="btn btn-primary btn-sm">Save Time Adjustment</button>
            </div>
          </form>
        )}
      </div>

      {/* Published Schedule View (Visible to both Employees & Managers; Managers get Edit & Cancel) */}
      <ScheduleView
        token={token}
        locations={locations}
        employees={employees}
        selectedLocationId={selectedLocationId}
        canManage={canManage}
      />

      <div className="kpi-grid">
        <div className="kpi-card"><div className="kpi-label">Hours Worked</div><div className="kpi-value">{formatDuration(totalRegularMin)}</div></div>
        <div className="kpi-card"><div className="kpi-label">Break Time</div><div className="kpi-value">{formatDuration(totalBreakMin)}</div></div>
        <div className="kpi-card"><div className="kpi-label">Overtime</div><div className="kpi-value">{formatDuration(totalOvertimeMin)}</div></div>
        <div className="kpi-card"><div className="kpi-label">Manager Queue</div><div className="kpi-value">{issueTimesheets.length}</div><div className="kpi-meta">Needs approval or punch fix</div></div>
      </div>

      <div className="two-col-grid">
        <div className="card">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.75rem" }}>
            <h3 className="card-title" style={{ margin: 0 }}>
              {activeRole === "employee" ? "My Pay Periods" : `Pay Periods & Staff (${timesheets.length})`}
            </h3>
            {canManage && (
              <button type="button" className="btn btn-sm" onClick={() => void exportApprovedCsv()}>
                Export Approved Hours
              </button>
            )}
          </div>

          {canManage && (
            <div className="inline-edit-box" style={{ marginTop: 0, marginBottom: "0.85rem" }}>
              <div className="form-grid">
                <label>From<input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} /></label>
                <label>To<input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} /></label>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void generateTimesheet()}>
                  Generate Timesheet
                </button>
              </div>
            </div>
          )}

          {canManage && employees.length > 0 && (
            <div style={{ marginBottom: "0.85rem", display: "grid", gap: "0.4rem" }}>
              {employees.map((emp) => (
                <div key={emp.id} className="inline-edit-box" style={{ marginTop: 0, padding: "0.6rem 0.75rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <strong>{emp.fullName}</strong>{" "}
                      <span style={{ fontSize: "0.78rem", color: "var(--muted)" }}>{emp.hourlyRate ? `· $${emp.hourlyRate}/hr` : ""}</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEditingEmpId(emp.id);
                        setEditEmpName(emp.fullName);
                        setEditEmpRate(emp.hourlyRate ?? "");
                      }}
                    >
                      Edit
                    </button>
                  </div>
                  {editingEmpId === emp.id && (
                    <div className="form-grid" style={{ marginTop: "0.5rem" }}>
                      <label>Name<input value={editEmpName} onChange={(e) => setEditEmpName(e.target.value)} /></label>
                      <label>Rate ($/hr)<input value={editEmpRate} onChange={(e) => setEditEmpRate(e.target.value)} /></label>
                      <div style={{ display: "flex", gap: "0.35rem" }}>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveEmployeeEdit(emp.id)}>Save</button>
                        <button type="button" className="btn btn-sm" onClick={() => setEditingEmpId(null)}>Cancel</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {timesheets.length === 0 ? (
            <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.875rem" }}>No pay-period summaries generated yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Staff</th><th>Dates</th><th>Hours</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>
                  {timesheets.map((t) => (
                    <tr key={t.id}>
                      <td><strong>{t.employee.fullName}</strong></td>
                      <td className="tabular">{t.periodStartUtc.slice(0, 10)} → {t.periodEndUtc.slice(0, 10)}</td>
                      <td className="tabular">{formatDuration(t.regularMinutes)}</td>
                      <td>
                        <span className={`badge ${t.hasMissedCheckout ? "badge-high" : t.status === "approved" ? "badge-ok" : "badge-indigo"}`}>
                          {t.hasMissedCheckout ? "Missed Checkout" : t.status}
                        </span>
                      </td>
                      <td>
                        {canManage && t.status === "submitted" && !t.hasMissedCheckout && (
                          <button type="button" className="btn btn-sm" onClick={() => void approveTimesheet(t.id)}>Approve</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h3 className="card-title">Recent Time Punches</h3>
          {events.length === 0 ? (
            <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.875rem" }}>No punches yet.</p>
          ) : (
            <div>
              {events.slice(0, 12).map((ev) => (
                <div key={ev.id} className="timeline-item">
                  <div>
                    <div style={{ fontSize: "0.86rem", fontWeight: 600 }}>
                      {formatEventLabel(ev.eventType)} <span className="badge badge-indigo">{ev.location.code}</span>
                    </div>
                    <div style={{ fontSize: "0.76rem", color: "var(--muted)", marginTop: "0.15rem" }}>
                      {ev.employee.fullName} {ev.isManualCorrection ? `· Corrected (${ev.correctionReason ?? "Manager"})` : ""}
                    </div>
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }} className="tabular">
                    {new Date(ev.eventTimeUtc).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    <div style={{ fontSize: "0.68rem" }}>{new Date(ev.eventTimeUtc).toLocaleDateString()}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
