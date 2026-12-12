import { useEffect, useState } from "react";
import { CalendarClock, ChevronRight, ClipboardList, Fuel, Inbox, Package } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import type { PublishedViewsResult } from "../components/MetadataRenderer.tsx";
import { Badge, Empty, money, shortDate } from "../components/ui.tsx";

interface OverviewResponse {
  calculatedAtUtc: string;
  currency: string;
  kpis: {
    billsAndRenewalsDue: number;
    draftObligationsCount: number;
    fuelFlagsCount: number;
    fuelPotentialExposure: string;
    fuelVerifiedDiscrepancy: string;
    fuelRecoveredCredit: string;
    lowStockCount: number;
    onDutyCount: number;
    fuelAwaitingInvoiceCount?: number;
    inboxPendingCount?: number;
  };
  requiresAttention: Array<{
    moduleKey: string;
    targetType: string;
    targetId: string;
    locationId: string | null;
    locationCode: string;
    severity: string;
    title: string;
  }>;
  storeComparison: Array<{
    locationId: string;
    code: string;
    name: string;
    inventoryAuthorityMode: string;
    openObligations: number;
    fuelFlags: number;
    lowStockCount: number;
  }>;
}

const DEFAULT_WIDGETS = [
  { key: "fuel_checks", title: "Possible fuel overcharges" },
  { key: "fuel_waiting", title: "Deliveries waiting for invoice" },
  { key: "inbox", title: "Files to check in Inbox" },
  { key: "bills_due", title: "Bills and renewals due" },
  { key: "low_stock", title: "Low stock" },
  { key: "on_duty", title: "Staff on the clock" },
];

function tabFor(moduleKey: string): string {
  if (moduleKey === "fuel_delivery") return "fuel";
  if (moduleKey === "document") return "vault";
  if (moduleKey === "inventory_product") return "inventory";
  if (moduleKey === "workforce_employee") return "workforce";
  if (moduleKey === "review") return "review";
  return "overview";
}

function iconFor(moduleKey: string) {
  if (moduleKey === "fuel_delivery") return <Fuel />;
  if (moduleKey === "document") return <CalendarClock />;
  if (moduleKey === "inventory_product") return <Package />;
  if (moduleKey === "review") return <Inbox />;
  return <ClipboardList />;
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function DashboardView({
  token,
  orgName,
  selectedLocationId,
  dateFrom,
  dateTo,
  onOpenRecord,
  onNavigate,
}: {
  token: string;
  orgName: string;
  selectedLocationId: string;
  dateFrom: string;
  dateTo: string;
  onOpenRecord: (tab: string, recordId: string, locationId?: string | null) => void;
  onNavigate: (tab: string) => void;
}) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [widgets, setWidgets] = useState<Array<{ key: string; title: string }>>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const qs = selectedLocationId ? `?locationId=${encodeURIComponent(selectedLocationId)}` : "";
    Promise.all([
      apiRequest<OverviewResponse>(`/dashboard/overview${qs}`, { token }),
      apiRequest<PublishedViewsResult>("/views", { token }).catch(() => null),
    ])
      .then(([res, views]) => {
        setData(res);
        const custom = (views?.dashboardLayouts[0]?.widgets ?? [])
          .map((w, idx) => ({
            key: w.widgetKey ?? w.key ?? "",
            title: w.title,
            enabled: w.visible ?? w.enabled ?? true,
            order: w.order ?? idx,
          }))
          .filter((w) => w.enabled && w.key)
          .sort((a, b) => a.order - b.order);
        setWidgets(custom);
        setError("");
      })
      .catch((err) => setError(errorText(err)));
  }, [token, selectedLocationId]);

  if (error) {
    return (
      <div role="alert" className="alert-banner error">
        {error}
      </div>
    );
  }
  if (!data) return <Empty title="Loading today's summary" />;

  const k = data.kpis;
  const tile = (key: string) => {
    switch (key) {
      case "fuel_checks":
        return {
          value: money(k.fuelPotentialExposure),
          meta: `${k.fuelFlagsCount} to look at`,
          tab: "fuel",
          tone: k.fuelFlagsCount > 0 ? "alert" : "",
        };
      case "fuel_waiting":
        return { value: String(k.fuelAwaitingInvoiceCount ?? 0), meta: "Logged, no invoice yet", tab: "fuel", tone: "" };
      case "recovered_credit":
        return { value: money(k.fuelRecoveredCredit), meta: `${money(k.fuelVerifiedDiscrepancy)} confirmed`, tab: "fuel", tone: "ok" };
      case "inbox":
        return { value: String(k.inboxPendingCount ?? 0), meta: "Uploads waiting for a look", tab: "review", tone: "" };
      case "bills_due":
        return {
          value: String(k.billsAndRenewalsDue),
          meta: k.draftObligationsCount > 0 ? `${k.draftObligationsCount} need a date` : "Due or overdue",
          tab: "vault",
          tone: k.billsAndRenewalsDue > 0 ? "warn" : "",
        };
      case "low_stock":
        return { value: String(k.lowStockCount), meta: "At or below the minimum", tab: "inventory", tone: k.lowStockCount > 0 ? "warn" : "" };
      default:
        return { value: String(k.onDutyCount), meta: "Clocked in now", tab: "workforce", tone: "" };
    }
  };

  const shown = widgets.length > 0 ? widgets : DEFAULT_WIDGETS;
  const urgent = data.requiresAttention.filter((i) => i.severity === "high").length;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{greeting()}</h1>
          <p className="page-subtitle">
            {orgName}, {data.storeComparison.length} store{data.storeComparison.length === 1 ? "" : "s"}. Updated{" "}
            {new Date(data.calculatedAtUtc).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            {(dateFrom || dateTo) && `. Dates: ${dateFrom ? shortDate(dateFrom) : "start"} to ${dateTo ? shortDate(dateTo) : "today"}`}.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => onNavigate("review")}>
            <Inbox />
            Open Inbox
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("fuel")}>
            <Fuel />
            Fuel
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        {shown.map((w) => {
          const t = tile(w.key);
          return (
            <button key={w.key} type="button" className={`kpi-card ${t.tone}`} onClick={() => onNavigate(t.tab)}>
              <div className="kpi-label">{w.title}</div>
              <div className="kpi-value">{t.value}</div>
              <div className="kpi-meta">{t.meta}</div>
            </button>
          );
        })}
      </div>

      <div className="card flush">
        <div className="card-header">
          <div>
            <h2 className="card-title">Needs your attention</h2>
            <p className="card-sub">
              {data.requiresAttention.length === 0
                ? "Nothing is open."
                : `${data.requiresAttention.length} open item${data.requiresAttention.length === 1 ? "" : "s"}${urgent > 0 ? `, ${urgent} urgent` : ""}. Click one to open it.`}
            </p>
          </div>
        </div>
        {data.requiresAttention.length === 0 ? (
          <Empty title="All clear">
            <span>No overcharges, overdue bills or low stock right now.</span>
          </Empty>
        ) : (
          <ul className="attention-list">
            {data.requiresAttention.map((item, idx) => (
              <li
                key={`${item.targetId}-${idx}`}
                className="attention-item"
                role="button"
                tabIndex={0}
                onClick={() => onOpenRecord(tabFor(item.moduleKey), item.targetId, item.locationId)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onOpenRecord(tabFor(item.moduleKey), item.targetId, item.locationId);
                }}
              >
                <div className={`attention-icon ${item.severity === "high" ? "alert" : "warn"}`}>{iconFor(item.moduleKey)}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="attention-title">{item.title}</div>
                  <div className="attention-meta">{item.locationCode === "ORG" ? "All stores" : item.locationCode}</div>
                </div>
                {item.severity === "high" && <Badge tone="alert">Urgent</Badge>}
                <ChevronRight size={16} color="var(--faint)" />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card flush">
        <div className="card-header">
          <h2 className="card-title">Stores</h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Store</th>
                <th className="num">Fuel to look at</th>
                <th className="num">Bills open</th>
                <th className="num">Low stock</th>
              </tr>
            </thead>
            <tbody>
              {data.storeComparison.map((s) => (
                <tr key={s.locationId}>
                  <td>
                    <span className="store-tag">{s.code}</span>
                    <span className="muted" style={{ marginLeft: "0.5rem" }}>
                      {s.name}
                    </span>
                  </td>
                  <td className="num" style={{ color: s.fuelFlags > 0 ? "var(--danger-text)" : undefined, fontWeight: s.fuelFlags > 0 ? 600 : 400 }}>
                    {s.fuelFlags}
                  </td>
                  <td className="num">{s.openObligations}</td>
                  <td className="num">{s.lowStockCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
