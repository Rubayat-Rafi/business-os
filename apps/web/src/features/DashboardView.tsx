import { useEffect, useState } from "react";
import {
  BarChart3,
  CalendarClock,
  ChevronRight,
  ClipboardList,
  Clock,
  Folder,
  Fuel,
  Inbox,
  Package,
  Receipt,
  ScanText,
} from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { DonutBreakdownChart, GroupedBarChart, SegmentedMeterBar, type StoreBarDatum } from "../components/Charts.tsx";
import { Badge, Empty, TableSkeleton, money, shortDate } from "../components/ui.tsx";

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

interface OcrSummaryRow {
  id: string;
  status: string;
  total: string | null;
}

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
  onNavigate: (tab: string, locationId?: string) => void;
}) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [ocrRows, setOcrRows] = useState<OcrSummaryRow[]>([]);
  const [storeMode, setStoreMode] = useState<"chart" | "table">("chart");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams();
    if (selectedLocationId) params.set("locationId", selectedLocationId);
    if (dateFrom) params.set("from", dateFrom);
    if (dateTo) params.set("to", dateTo);
    const qs = params.toString() ? `?${params.toString()}` : "";

    Promise.all([
      apiRequest<OverviewResponse>(`/dashboard/overview${qs}`, { token }),
      apiRequest<OcrSummaryRow[]>(`/ocr-records${qs}`, { token }).catch(() => []),
    ])
      .then(([res, ocr]) => {
        if (!active) return;
        setData(res);
        setOcrRows(Array.isArray(ocr) ? ocr : []);
        setError("");
      })
      .catch((err) => {
        if (!active) return;
        setError(errorText(err));
      });
    return () => {
      active = false;
    };
  }, [token, selectedLocationId, dateFrom, dateTo]);

  if (error) {
    return (
      <div role="alert" className="alert-banner error">
        {error}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="stack">
        <div className="qb-quick-strip" aria-hidden="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="qb-quick-tile">
              <span className="skeleton" style={{ width: 40, height: 40, borderRadius: 11, flexShrink: 0 }} />
              <div style={{ flex: 1, display: "grid", gap: "0.35rem" }}>
                <span className="skeleton" style={{ width: "68%", height: 13 }} />
                <span className="skeleton" style={{ width: "48%", height: 10 }} />
              </div>
            </div>
          ))}
        </div>
        <div className="qb-overview-grid" aria-hidden="true">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="qb-widget">
              <span className="skeleton" style={{ width: "45%", height: 11 }} />
              <span className="skeleton" style={{ width: "55%", height: 30 }} />
              <span className="skeleton" style={{ width: "100%", height: 14, borderRadius: 999 }} />
              <span className="skeleton" style={{ width: "70%", height: 11 }} />
            </div>
          ))}
        </div>
        <div className="card flush">
          <div className="card-header">
            <span className="skeleton" style={{ width: 180, height: 16 }} />
          </div>
          <TableSkeleton columns={4} rows={5} />
        </div>
      </div>
    );
  }

  const k = data.kpis;
  const urgent = data.requiresAttention.filter((i) => i.severity === "high").length;

  const exposureAmt = Math.max(0, Number(k.fuelPotentialExposure || 0));
  const confirmedAmt = Math.max(0, Number(k.fuelVerifiedDiscrepancy || 0));
  const recoveredAmt = Math.max(0, Number(k.fuelRecoveredCredit || 0));

  const ocrPending = ocrRows.filter((r) => r.status === "pending_review");
  const ocrApproved = ocrRows.filter((r) => r.status === "approved");
  const ocrPendingSum = ocrPending.reduce((s, r) => s + (Number.isFinite(Number(r.total)) ? Number(r.total) : 0), 0);
  const ocrApprovedSum = ocrApproved.reduce((s, r) => s + (Number.isFinite(Number(r.total)) ? Number(r.total) : 0), 0);

  const totalAttentionCount =
    k.billsAndRenewalsDue + k.fuelFlagsCount + k.lowStockCount + (k.inboxPendingCount ?? 0) + ocrPending.length;

  const storeBarData: StoreBarDatum[] = data.storeComparison.map((s) => ({
    key: s.locationId,
    label: s.code,
    subLabel: s.name,
    values: [
      { key: "fuel", label: "Fuel flags", value: s.fuelFlags, color: "#d52b1e" },
      { key: "bills", label: "Bills open", value: s.openObligations, color: "#e97700" },
      { key: "stock", label: "Low stock", value: s.lowStockCount, color: "#0077c5" },
    ],
    onClick: () =>
      onNavigate(s.fuelFlags > 0 ? "fuel" : s.openObligations > 0 ? "vault" : "inventory", s.locationId),
  }));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">
            {greeting()} · {orgName}
          </h1>
          <p className="page-subtitle">
            {data.storeComparison.length} store{data.storeComparison.length === 1 ? "" : "s"} tracked · Updated{" "}
            {new Date(data.calculatedAtUtc).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            {(dateFrom || dateTo) && ` · Period ${dateFrom ? shortDate(dateFrom) : "start"} to ${dateTo ? shortDate(dateTo) : "today"}`}
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => onNavigate("review")}>
            <Inbox />
            Inbox ({k.inboxPendingCount ?? 0})
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("ocr")}>
            <ScanText />
            Scan Receipt or Invoice
          </button>
        </div>
      </div>

      {/* QuickBooks "What would you like to do?" shortcut strip */}
      <div className="qb-quick-strip" aria-label="Quick shortcuts">
        <button type="button" className="qb-quick-tile" onClick={() => onNavigate("ocr")}>
          <span className="qb-quick-icon">
            <Receipt />
          </span>
          <div>
            <strong>Scan Receipt</strong>
            <span>PDF &amp; photo OCR</span>
          </div>
        </button>

        <button type="button" className="qb-quick-tile" onClick={() => onNavigate("fuel")}>
          <span className="qb-quick-icon">
            <Fuel />
          </span>
          <div>
            <strong>Fuel Audit</strong>
            <span>{k.fuelFlagsCount} flagged</span>
          </div>
        </button>

        <button type="button" className="qb-quick-tile" onClick={() => onNavigate("vault")}>
          <span className="qb-quick-icon">
            <Folder />
          </span>
          <div>
            <strong>Bills &amp; Permits</strong>
            <span>{k.billsAndRenewalsDue} due</span>
          </div>
        </button>

        <button type="button" className="qb-quick-tile" onClick={() => onNavigate("inventory")}>
          <span className="qb-quick-icon">
            <Package />
          </span>
          <div>
            <strong>Receive Stock</strong>
            <span>{k.lowStockCount} low SKUs</span>
          </div>
        </button>

        <button type="button" className="qb-quick-tile" onClick={() => onNavigate("review")}>
          <span className="qb-quick-icon">
            <Inbox />
          </span>
          <div>
            <strong>Document Inbox</strong>
            <span>{k.inboxPendingCount ?? 0} waiting</span>
          </div>
        </button>

        <button type="button" className="qb-quick-tile" onClick={() => onNavigate("workforce")}>
          <span className="qb-quick-icon">
            <Clock />
          </span>
          <div>
            <strong>On the Clock</strong>
            <span>{k.onDutyCount} active staff</span>
          </div>
        </button>
      </div>

      {/* QuickBooks Visual Overview Widgets */}
      <div className="qb-overview-grid">
        <section className="qb-widget">
          <div className="qb-widget-head">
            <span className="qb-widget-title">Fuel Pricing &amp; Overcharges</span>
            <Badge tone={k.fuelFlagsCount > 0 ? "alert" : "ok"}>{k.fuelFlagsCount} to check</Badge>
          </div>
          <div>
            <div className="qb-widget-big" style={{ color: exposureAmt > 0 ? "var(--danger-text)" : "var(--ok)" }}>
              {money(k.fuelPotentialExposure)}
            </div>
            <div className="qb-widget-sub">
              Potential fuel overcharge exposure · {k.fuelAwaitingInvoiceCount ?? 0} loads waiting for invoice
            </div>
          </div>
          <SegmentedMeterBar
            emptyLabel="No fuel discrepancies"
            segments={[
              {
                key: "exposure",
                label: "Possible",
                value: exposureAmt,
                displayValue: money(exposureAmt),
                color: "#d52b1e",
                onClick: () => onNavigate("fuel"),
              },
              {
                key: "confirmed",
                label: "Confirmed",
                value: confirmedAmt,
                displayValue: money(confirmedAmt),
                color: "#e97700",
                onClick: () => onNavigate("fuel"),
              },
              {
                key: "recovered",
                label: "Recovered",
                value: recoveredAmt,
                displayValue: money(recoveredAmt),
                color: "#2ca01c",
                onClick: () => onNavigate("fuel"),
              },
            ]}
          />
          <div className="qb-widget-foot">
            <span className="muted">Compare vendor invoices vs delivery-day rack price</span>
            <button type="button" className="btn-link" onClick={() => onNavigate("fuel")}>
              Open Fuel Audit →
            </button>
          </div>
        </section>

        <section className="qb-widget">
          <div className="qb-widget-head">
            <span className="qb-widget-title">Receipts &amp; OCR Bookkeeping</span>
            <Badge tone={ocrPending.length > 0 ? "warn" : "ok"}>{ocrPending.length} For Review</Badge>
          </div>
          <div>
            <div className="qb-widget-big">{money(ocrPendingSum > 0 ? ocrPendingSum : ocrApprovedSum)}</div>
            <div className="qb-widget-sub">
              {ocrPendingSum > 0
                ? `${ocrPending.length} scanned doc${ocrPending.length === 1 ? "" : "s"} waiting to post`
                : `${ocrApproved.length} scan${ocrApproved.length === 1 ? "" : "s"} posted to books`}
            </div>
          </div>
          <SegmentedMeterBar
            emptyLabel="Drop receipts into OCR Scanner to track"
            segments={[
              {
                key: "ocr_pending",
                label: "For review",
                value: Math.max(ocrPendingSum, ocrPending.length),
                displayValue: `${ocrPending.length} (${money(ocrPendingSum)})`,
                color: "#e97700",
                onClick: () => onNavigate("ocr"),
              },
              {
                key: "ocr_posted",
                label: "Posted",
                value: Math.max(ocrApprovedSum, ocrApproved.length),
                displayValue: `${ocrApproved.length} (${money(ocrApprovedSum)})`,
                color: "#2ca01c",
                onClick: () => onNavigate("ocr"),
              },
            ]}
          />
          <div className="qb-widget-foot">
            <span className="muted">Post scanned receipts to Bills, Fuel, or Stock</span>
            <button type="button" className="btn-link" onClick={() => onNavigate("ocr")}>
              Review Receipts →
            </button>
          </div>
        </section>

        <section className="qb-widget">
          <div className="qb-widget-head">
            <span className="qb-widget-title">Open Tasks Breakdown</span>
            <Badge tone={urgent > 0 ? "alert" : "info"}>{totalAttentionCount} total</Badge>
          </div>
          <DonutBreakdownChart
            centerLabel="Open items"
            centerValue={String(totalAttentionCount)}
            size={140}
            segments={[
              {
                key: "bills",
                label: "Bills & Permits Due",
                value: k.billsAndRenewalsDue,
                color: "#e97700",
                onClick: () => onNavigate("vault"),
              },
              {
                key: "fuel",
                label: "Fuel Overcharges",
                value: k.fuelFlagsCount,
                color: "#d52b1e",
                onClick: () => onNavigate("fuel"),
              },
              {
                key: "stock",
                label: "Low Stock SKUs",
                value: k.lowStockCount,
                color: "#0077c5",
                onClick: () => onNavigate("inventory"),
              },
              {
                key: "ocr",
                label: "OCR & Inbox",
                value: (k.inboxPendingCount ?? 0) + ocrPending.length,
                color: "#2ca01c",
                onClick: () => onNavigate(ocrPending.length > 0 ? "ocr" : "review"),
              },
            ]}
          />
          <div className="qb-widget-foot">
            <span className="muted">{k.draftObligationsCount} bills still need due dates</span>
            <button type="button" className="btn-link" onClick={() => onNavigate("vault")}>
              View Bills →
            </button>
          </div>
        </section>
      </div>

      {/* Store-by-Store Visual Comparison + Table Toggle */}
      <div className="card">
        <div className="row between" style={{ marginBottom: "0.85rem" }}>
          <div>
            <h2 className="card-title" style={{ margin: 0, display: "flex", alignItems: "center", gap: "0.45rem" }}>
              <BarChart3 size={18} style={{ color: "var(--primary)" }} />
              <span>Store Comparison</span>
            </h2>
            <p className="card-sub">Open fuel checks, bills due, and low stock items across every location</p>
          </div>
          <div className="segmented" style={{ margin: 0 }}>
            <button type="button" className={storeMode === "chart" ? "active" : ""} onClick={() => setStoreMode("chart")}>
              Visual Chart
            </button>
            <button type="button" className={storeMode === "table" ? "active" : ""} onClick={() => setStoreMode("table")}>
              Ledger Table
            </button>
          </div>
        </div>

        {storeMode === "chart" ? (
          <GroupedBarChart data={storeBarData} height={190} />
        ) : (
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
                    <td className="num" style={{ color: s.fuelFlags > 0 ? "var(--danger-text)" : undefined, fontWeight: s.fuelFlags > 0 ? 700 : 400 }}>
                      {s.fuelFlags}
                    </td>
                    <td className="num">{s.openObligations}</td>
                    <td className="num">{s.lowStockCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Priority To-Do List */}
      <div className="card flush">
        <div className="card-header">
          <div>
            <h2 className="card-title">Action Items</h2>
            <p className="card-sub">
              {data.requiresAttention.length === 0
                ? "Everything is balanced and caught up."
                : `${data.requiresAttention.length} open item${data.requiresAttention.length === 1 ? "" : "s"}${urgent > 0 ? `, ${urgent} urgent` : ""}. Click any item to resolve it.`}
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
    </div>
  );
}
