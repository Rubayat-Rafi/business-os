import { useCallback, useEffect, useMemo, useState } from "react";
import { Coffee, Download, LogIn, LogOut, Pencil, Play, Plus, Wrench } from "lucide-react";
import { ApiError, apiDownload, apiRequest, errorText } from "../api.ts";
import { InlineConfigRequestWidget } from "../components/MetadataRenderer.tsx";
import { Badge, Empty, Sheet, TableSkeleton, money, shortDate, storeLabel, type Tone } from "../components/ui.tsx";
import { enqueueOfflineAttendancePunch } from "../platform/device.ts";
import { ScheduleView } from "./ScheduleView.tsx";

interface EmployeeRow {
  id: string;
  employeeCode: string;
  fullName: string;
  hourlyRate: string | null;
  assignments?: Array<{ locationId: string; isPrimary: boolean; location?: { id: string; code: string; name: string } }>;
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

type LocationRow = { id: string; code: string; name: string };
type Punch = "clock_in" | "clock_out" | "break_start" | "break_end";
type ShiftState = "on" | "break" | "off";

const PUNCH_LABEL: Record<string, string> = {
  clock_in: "Clocked in",
  clock_out: "Clocked out",
  break_start: "Break started",
  break_end: "Break ended",
};

const SHEET_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Missing a clock out", tone: "alert" },
  submitted: { label: "Waiting for approval", tone: "warn" },
  approved: { label: "Approved", tone: "ok" },
  exported: { label: "Sent to payroll", tone: "ok" },
};

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function stateFrom(lastEvent: string | undefined): ShiftState {
  if (lastEvent === "clock_in" || lastEvent === "break_end") return "on";
  if (lastEvent === "break_start") return "break";
  return "off";
}

const STATE_LABEL: Record<ShiftState, string> = { on: "On shift", break: "On break", off: "Off the clock" };

function localDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function WorkforceView({
  token,
  locations,
  selectedLocationId,
  activeRole,
  userDisplayName,
  onOfflineQueueChange,
}: {
  token: string;
  locations: LocationRow[];
  selectedLocationId: string;
  activeRole: string | null;
  userDisplayName?: string;
  onOfflineQueueChange?: (count: number) => void;
}) {
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [events, setEvents] = useState<AttendanceRow[]>([]);
  const [timesheets, setTimesheets] = useState<TimesheetRow[]>([]);
  const [selectedEmpId, setSelectedEmpId] = useState("");
  const [clockStoreId, setClockStoreId] = useState("");
  const [tab, setTab] = useState<"clock" | "shifts" | "hours" | "staff">("clock");
  const [sheet, setSheet] = useState<null | { kind: "fix" } | { kind: "staff"; emp: EmployeeRow | null }>(null);
  const [periodStart, setPeriodStart] = useState(() => localDate(-7));
  const [periodEnd, setPeriodEnd] = useState(() => localDate(0));
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const isEmployee = activeRole === "employee";
  const canManage = !isEmployee && activeRole !== "reviewer_accountant";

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
      setSelectedEmpId((cur) => (cur && emps.some((e) => e.id === cur) ? cur : (emps[0]?.id ?? "")));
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

  const selectedEmp = employees.find((e) => e.id === selectedEmpId) ?? null;

  // The stores the chosen person works at. The clock uses one of them.
  const clockStores = useMemo(() => {
    const assigned = (selectedEmp?.assignments ?? []).map((a) => a.locationId);
    const list = assigned.length > 0 ? locations.filter((l) => assigned.includes(l.id)) : locations;
    return list.length > 0 ? list : locations;
  }, [selectedEmp, locations]);

  useEffect(() => {
    if (clockStores.some((l) => l.id === clockStoreId)) return;
    const primary = selectedEmp?.assignments?.find((a) => a.isPrimary)?.locationId;
    const pick =
      clockStores.find((l) => l.id === selectedLocationId)?.id ?? clockStores.find((l) => l.id === primary)?.id ?? clockStores[0]?.id ?? "";
    setClockStoreId(pick);
  }, [clockStores, clockStoreId, selectedEmp, selectedLocationId]);

  const lastByEmployee = useMemo(() => {
    const map = new Map<string, AttendanceRow>();
    for (const ev of events) if (!map.has(ev.employee.id)) map.set(ev.employee.id, ev);
    return map;
  }, [events]);

  const myState = stateFrom(selectedEmp ? lastByEmployee.get(selectedEmp.id)?.eventType : events[0]?.eventType);
  const onShift = employees.filter((e) => stateFrom(lastByEmployee.get(e.id)?.eventType) !== "off");
  const visibleEvents = events.filter((e) => !selectedLocationId || e.location.id === selectedLocationId);
  const needApproval = timesheets.filter((t) => t.status === "submitted" || t.hasMissedCheckout);
  const clockStore = locations.find((l) => l.id === clockStoreId);

  async function punch(eventType: Punch) {
    setError("");
    setMessage("");
    if (!clockStoreId) return setError("Pick a store first.");
    const clientId = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const employeeId = isEmployee ? undefined : selectedEmpId || undefined;
    setBusy(eventType);
    try {
      await apiRequest("/workforce/attendance/events", {
        token,
        method: "POST",
        body: { ...(employeeId ? { employeeId } : {}), locationId: clockStoreId, eventType, clientEventId: clientId },
      });
      setMessage(`${PUNCH_LABEL[eventType]} at ${time(new Date().toISOString())}${selectedEmp && !isEmployee ? ` for ${selectedEmp.fullName}` : ""}.`);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        const queue = enqueueOfflineAttendancePunch({
          clientId,
          locationId: clockStoreId,
          ...(employeeId ? { employeeId } : {}),
          eventType,
          capturedAtUtc: new Date().toISOString(),
        });
        onOfflineQueueChange?.(queue.length);
        setMessage(
          `No connection. ${PUNCH_LABEL[eventType]} is saved on this device with the time ${time(new Date().toISOString())}. Tap Send at the top when the connection is back.`,
        );
      } else {
        setError(errorText(err));
      }
    } finally {
      setBusy("");
    }
  }

  async function makeTimesheet() {
    setError("");
    if (!selectedEmpId) return setError("Pick a person.");
    if (!periodStart || !periodEnd || periodStart > periodEnd) return setError("Pick a start date before the end date.");
    setBusy("timesheet");
    try {
      await apiRequest("/workforce/timesheets/generate", {
        token,
        method: "POST",
        body: {
          employeeId: selectedEmpId,
          ...(selectedLocationId ? { locationId: selectedLocationId } : {}),
          // Whole local days, sent as exact moments.
          periodStartUtc: new Date(`${periodStart}T00:00:00`).toISOString(),
          periodEndUtc: new Date(`${periodEnd}T23:59:59.999`).toISOString(),
        },
      });
      setMessage("Timesheet made. Approve it when the hours look right.");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  async function approve(id: string) {
    setError("");
    setBusy(id);
    try {
      await apiRequest(`/workforce/timesheets/${id}/approve`, { token, method: "POST" });
      setMessage("Timesheet approved.");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  async function downloadApproved() {
    setError("");
    try {
      await apiDownload("/workforce/timesheets/export", token, "approved-hours.csv");
    } catch (err) {
      setError(errorText(err));
    }
  }

  const banners = (
    <>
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
    </>
  );

  const clockButtons = (
    <div className="clock-action-grid">
      <button type="button" className="clock-action-btn clock-in" disabled={Boolean(busy) || myState !== "off"} onClick={() => void punch("clock_in")}>
        <LogIn />
        Clock in
      </button>
      <button type="button" className="clock-action-btn" disabled={Boolean(busy) || myState !== "on"} onClick={() => void punch("break_start")}>
        <Coffee />
        Start break
      </button>
      <button type="button" className="clock-action-btn" disabled={Boolean(busy) || myState !== "break"} onClick={() => void punch("break_end")}>
        <Play />
        End break
      </button>
      <button type="button" className="clock-action-btn clock-out" disabled={Boolean(busy) || myState === "off"} onClick={() => void punch("clock_out")}>
        <LogOut />
        Clock out
      </button>
    </div>
  );

  const punchList = (rows: AttendanceRow[], showName: boolean) =>
    rows.length === 0 ? (
      <Empty title="No punches yet" />
    ) : (
      <div>
        {rows.slice(0, 15).map((ev) => (
          <div key={ev.id} className="timeline-item">
            <div>
              <div style={{ fontWeight: 550, fontSize: "0.88rem" }}>
                {showName
                  ? `${ev.employee.fullName}, ${(PUNCH_LABEL[ev.eventType] ?? ev.eventType).toLowerCase()}`
                  : (PUNCH_LABEL[ev.eventType] ?? ev.eventType)}
              </div>
              <div className="small muted">
                {ev.location.code}
                {ev.isManualCorrection ? `, added by a manager${ev.correctionReason ? `: ${ev.correctionReason}` : ""}` : ""}
              </div>
            </div>
            <div className="small muted" style={{ textAlign: "right" }}>
              <div>{time(ev.eventTimeUtc)}</div>
              <div>{shortDate(ev.eventTimeUtc)}</div>
            </div>
          </div>
        ))}
      </div>
    );

  const hoursTable = (rows: TimesheetRow[], showName: boolean) =>
    loading && rows.length === 0 ? (
      <TableSkeleton columns={(showName ? 6 : 5) + (canManage ? 1 : 0)} rows={5} />
    ) : rows.length === 0 ? (
      <Empty title="No timesheets yet">{canManage ? "Pick a person and dates above, then make a timesheet." : "Your manager makes them for each pay period."}</Empty>
    ) : (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {showName && <th>Person</th>}
              <th>Pay period</th>
              <th className="num">Hours</th>
              <th className="num">Breaks</th>
              <th className="num">Overtime</th>
              <th>Status</th>
              {canManage && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => {
              const st = t.hasMissedCheckout ? SHEET_STATUS.open! : (SHEET_STATUS[t.status] ?? { label: t.status, tone: "neutral" as Tone });
              return (
                <tr key={t.id}>
                  {showName && <td style={{ fontWeight: 550 }}>{t.employee.fullName}</td>}
                  <td>
                    {shortDate(t.periodStartUtc)} to {shortDate(t.periodEndUtc)}
                  </td>
                  <td className="num">{duration(t.regularMinutes)}</td>
                  <td className="num">{duration(t.breakMinutes)}</td>
                  <td className="num">{t.overtimeMinutes > 0 ? duration(t.overtimeMinutes) : ""}</td>
                  <td>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </td>
                  {canManage && (
                    <td className="num">
                      {t.status === "submitted" && !t.hasMissedCheckout && (
                        <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void approve(t.id)}>
                          Approve
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );

  // ---------- Employee screen ----------
  if (isEmployee) {
    return (
      <div>
        <div className="emp-hero">
          <div className="row between">
            <div>
              <div className="shift-status-pill">
                <span className={`status-dot ${myState}`} />
                <span>{STATE_LABEL[myState]}</span>
              </div>
              <h1 className="page-title" style={{ margin: "0.7rem 0 0.2rem" }}>
                Hi, {userDisplayName ?? employees[0]?.fullName ?? "there"}
              </h1>
              <p className="page-subtitle" style={{ margin: 0 }}>
                {new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
              </p>
            </div>
            {clockStores.length > 1 ? (
              <label style={{ minWidth: 220 }}>
                Store
                <select value={clockStoreId} onChange={(e) => setClockStoreId(e.target.value)}>
                  {clockStores.map((l) => (
                    <option key={l.id} value={l.id}>
                      {storeLabel(l)}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              clockStore && <span className="store-tag">{storeLabel(clockStore)}</span>
            )}
          </div>
          <div style={{ marginTop: "1rem" }}>{clockButtons}</div>
        </div>
        {banners}
        <ScheduleView token={token} locations={locations} employees={employees} selectedLocationId={selectedLocationId} canManage={false} />
        <div className="two-col-grid">
          <div className="card">
            <h3 className="card-title">My hours</h3>
            {hoursTable(timesheets, false)}
          </div>
          <div className="card">
            <h3 className="card-title">My punches</h3>
            {punchList(events, false)}
          </div>
        </div>
      </div>
    );
  }

  // ---------- Manager screen ----------
  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Workforce</h1>
          <p className="page-subtitle">Who is working, shifts, and hours for each store.</p>
        </div>
        {canManage && (
          <div className="page-actions">
            <InlineConfigRequestWidget token={token} moduleKey="workforce_employee" />
            <button type="button" className="btn btn-sm" onClick={() => void downloadApproved()}>
              <Download />
              Approved hours
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setSheet({ kind: "staff", emp: null })}>
              <Plus />
              Add a person
            </button>
          </div>
        )}
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Working now</div>
          <div className="kpi-value">{onShift.length}</div>
          <div className="kpi-meta">{onShift.filter((e) => stateFrom(lastByEmployee.get(e.id)?.eventType) === "break").length} on break</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Staff</div>
          <div className="kpi-value">{employees.length}</div>
          <div className="kpi-meta">At the stores you can see</div>
        </div>
        <div className={`kpi-card ${needApproval.length > 0 ? "warn" : ""}`}>
          <div className="kpi-label">Timesheets to check</div>
          <div className="kpi-value">{needApproval.length}</div>
          <div className="kpi-meta">Waiting for approval or missing a clock out</div>
        </div>
      </div>

      <div className="segmented">
        <button type="button" className={tab === "clock" ? "active" : ""} onClick={() => setTab("clock")}>
          Time clock
        </button>
        <button type="button" className={tab === "shifts" ? "active" : ""} onClick={() => setTab("shifts")}>
          Shifts
        </button>
        <button type="button" className={tab === "hours" ? "active" : ""} onClick={() => setTab("hours")}>
          Hours
        </button>
        <button type="button" className={tab === "staff" ? "active" : ""} onClick={() => setTab("staff")}>
          Staff
        </button>
      </div>

      {banners}

      {tab === "clock" && (
        <div className="two-col-grid">
          <div className="card">
            <div className="row between" style={{ marginBottom: "0.85rem" }}>
              <h3 className="card-title" style={{ margin: 0 }}>
                Clock someone in or out
              </h3>
              <div className="shift-status-pill">
                <span className={`status-dot ${myState}`} />
                <span>{STATE_LABEL[myState]}</span>
              </div>
            </div>
            <div className="form-grid" style={{ marginBottom: "0.85rem" }}>
              <label>
                Person
                <select value={selectedEmpId} onChange={(e) => setSelectedEmpId(e.target.value)}>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.fullName}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Store
                <select value={clockStoreId} onChange={(e) => setClockStoreId(e.target.value)}>
                  {clockStores.map((l) => (
                    <option key={l.id} value={l.id}>
                      {storeLabel(l)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {clockButtons}
            {canManage && (
              <button type="button" className="btn btn-sm btn-ghost" style={{ marginTop: "0.75rem" }} onClick={() => setSheet({ kind: "fix" })}>
                <Wrench />
                Add a missed punch
              </button>
            )}
          </div>
          <div className="card">
            <h3 className="card-title">Working now</h3>
            {onShift.length === 0 ? (
              <Empty title="Nobody is clocked in" />
            ) : (
              <div className="stack" style={{ gap: "0.45rem", marginBottom: "1rem" }}>
                {onShift.map((e) => {
                  const last = lastByEmployee.get(e.id)!;
                  const st = stateFrom(last.eventType);
                  return (
                    <div key={e.id} className="row between">
                      <span style={{ fontWeight: 550 }}>{e.fullName}</span>
                      <span className="small muted">
                        {last.location.code}, {st === "break" ? "on break" : "since"} {time(last.eventTimeUtc)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="section-label">Recent punches</p>
            {punchList(visibleEvents, true)}
          </div>
        </div>
      )}

      {tab === "shifts" && (
        <ScheduleView token={token} locations={locations} employees={employees} selectedLocationId={selectedLocationId} canManage={canManage} />
      )}

      {tab === "hours" && (
        <div className="card">
          {canManage && (
            <div className="inline-edit-box" style={{ marginTop: 0, marginBottom: "1rem" }}>
              <p className="section-label" style={{ marginTop: 0 }}>
                Make a timesheet from the punches
              </p>
              <div className="form-grid">
                <label>
                  Person
                  <select value={selectedEmpId} onChange={(e) => setSelectedEmpId(e.target.value)}>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.fullName}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  From
                  <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
                </label>
                <label>
                  To
                  <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
                </label>
                <div style={{ alignSelf: "end" }}>
                  <button type="button" className="btn btn-primary" disabled={busy === "timesheet"} onClick={() => void makeTimesheet()}>
                    {busy === "timesheet" ? "Making..." : "Make timesheet"}
                  </button>
                </div>
              </div>
            </div>
          )}
          {hoursTable(timesheets, true)}
        </div>
      )}

      {tab === "staff" && (
        <div className="card flush">
          {loading && employees.length === 0 ? (
            <TableSkeleton columns={canManage ? 6 : 5} rows={5} />
          ) : employees.length === 0 ? (
            <Empty title="No staff yet">Add the first person with the button at the top.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Staff number</th>
                    <th>Stores</th>
                    <th className="num">Pay an hour</th>
                    <th>Now</th>
                    {canManage && <th />}
                  </tr>
                </thead>
                <tbody>
                  {employees.map((e) => {
                    const st = stateFrom(lastByEmployee.get(e.id)?.eventType);
                    return (
                      <tr key={e.id}>
                        <td style={{ fontWeight: 550 }}>{e.fullName}</td>
                        <td className="muted">{e.employeeCode}</td>
                        <td>
                          {(e.assignments ?? []).map((a) => (
                            <span key={a.locationId} className="grade-chip">
                              {a.location?.code ?? locations.find((l) => l.id === a.locationId)?.code ?? "Store"}
                            </span>
                          ))}
                        </td>
                        <td className="num">{e.hourlyRate ? money(e.hourlyRate) : ""}</td>
                        <td>
                          <Badge tone={st === "on" ? "ok" : st === "break" ? "warn" : "neutral"}>{STATE_LABEL[st]}</Badge>
                        </td>
                        {canManage && (
                          <td className="num">
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSheet({ kind: "staff", emp: e })}>
                              <Pencil />
                              Edit
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {sheet?.kind === "fix" && (
        <FixPunchSheet
          token={token}
          employees={employees}
          locations={locations}
          defaultEmployeeId={selectedEmpId}
          defaultLocationId={clockStoreId}
          onClose={() => setSheet(null)}
          onSaved={(msg) => {
            setSheet(null);
            setMessage(msg);
            void load();
          }}
        />
      )}
      {sheet?.kind === "staff" && (
        <StaffSheet
          token={token}
          emp={sheet.emp}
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
    </div>
  );
}

function FixPunchSheet({
  token,
  employees,
  locations,
  defaultEmployeeId,
  defaultLocationId,
  onClose,
  onSaved,
}: {
  token: string;
  employees: EmployeeRow[];
  locations: LocationRow[];
  defaultEmployeeId: string;
  defaultLocationId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState(defaultEmployeeId);
  const [locationId, setLocationId] = useState(defaultLocationId);
  const [type, setType] = useState<Punch>("clock_out");
  const [when, setWhen] = useState("");
  const [reason, setReason] = useState("Forgot to clock out");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setError("");
    if (!employeeId || !locationId) return setError("Pick the person and the store.");
    if (!when) return setError("Enter the date and time of the punch.");
    if (reason.trim().length < 3) return setError("Say why the punch is added.");
    setSaving(true);
    try {
      await apiRequest("/workforce/attendance/correct", {
        token,
        method: "POST",
        body: {
          employeeId,
          locationId,
          eventType: type,
          eventTimeUtc: new Date(when).toISOString(),
          correctionReason: reason.trim(),
          clientEventId: `corr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        },
      });
      onSaved("Punch added. The original punches are kept as they were.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title="Add a missed punch"
      subtitle="For a clock in, break or clock out that was not recorded. The record shows it was added by a manager."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving..." : "Add punch"}
          </button>
        </>
      }
    >
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <div className="form-grid">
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
        <label>
          Store
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {storeLabel(l)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Punch
          <select value={type} onChange={(e) => setType(e.target.value as Punch)}>
            <option value="clock_in">Clock in</option>
            <option value="break_start">Start break</option>
            <option value="break_end">End break</option>
            <option value="clock_out">Clock out</option>
          </select>
        </label>
        <label>
          Date and time
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </label>
      </div>
      <label>
        Reason
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
    </Sheet>
  );
}

function StaffSheet({
  token,
  emp,
  locations,
  defaultLocationId,
  onClose,
  onSaved,
}: {
  token: string;
  emp: EmployeeRow | null;
  locations: LocationRow[];
  defaultLocationId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(emp?.fullName ?? "");
  const [code, setCode] = useState(emp?.employeeCode ?? "");
  const [rate, setRate] = useState(emp?.hourlyRate ?? "");
  const [storeIds, setStoreIds] = useState<string[]>(() => {
    if (emp?.assignments?.length) return emp.assignments.map((a) => a.locationId);
    const initial = defaultLocationId || locations[0]?.id || "";
    return initial ? [initial] : [];
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function toggleStore(id: string) {
    setStoreIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function save() {
    setError("");
    const cleanRate = rate.replace(/[$,\s]/g, "");
    if (name.trim().length < 2) return setError("Enter the full name.");
    if (cleanRate && !/^\d+(?:\.\d{1,4})?$/.test(cleanRate)) return setError("The pay an hour is not a number.");
    if (!emp && code.trim().length < 2) return setError("Enter a staff number, for example E-104.");
    if (storeIds.length === 0) return setError("Pick at least one store.");
    setSaving(true);
    try {
      if (emp) {
        await apiRequest(`/workforce/employees/${emp.id}`, {
          token,
          method: "PATCH",
          body: { fullName: name.trim(), hourlyRate: cleanRate || null, locationIds: storeIds },
        });
        onSaved("Saved.");
      } else {
        await apiRequest("/workforce/employees", {
          token,
          method: "POST",
          body: { fullName: name.trim(), employeeCode: code.trim(), hourlyRate: cleanRate || null, locationIds: storeIds },
        });
        onSaved(`${name.trim()} added.`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title={emp ? `Edit ${emp.fullName}` : "Add a person"}
      subtitle={emp ? undefined : "Their sign-in is set up separately under Stores."}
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
        Full name
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="form-grid">
        <label>
          Staff number
          <input value={code} onChange={(e) => setCode(e.target.value)} disabled={Boolean(emp)} />
        </label>
        <label>
          Pay an hour
          <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="12.50" />
        </label>
      </div>
      <div>
        <p className="section-label" style={{ marginTop: 0 }}>
          Assigned stores
        </p>
        <div className="stack" style={{ gap: "0.45rem" }}>
          {locations.map((l) => (
            <label key={l.id} className="checkbox-label" style={{ fontWeight: 500 }}>
              <input
                type="checkbox"
                checked={storeIds.includes(l.id)}
                onChange={() => toggleStore(l.id)}
              />
              <span>{storeLabel(l)}</span>
            </label>
          ))}
        </div>
      </div>
    </Sheet>
  );
}
