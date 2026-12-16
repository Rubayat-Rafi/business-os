import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Cable,
  Clock,
  FileSpreadsheet,
  Folder,
  Fuel,
  Inbox,
  LayoutDashboard,
  LogOut,
  Moon,
  Package,
  Plus,
  Receipt,
  ScanText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
  type LucideIcon,
} from "lucide-react";
import { apiRequest, errorText } from "./api.ts";
import { storeLabel } from "./components/ui.tsx";
import { AiOpsWorkflowView } from "./features/AiOpsWorkflowView.tsx";
import { ChatbotDrawer } from "./features/ChatbotDrawer.tsx";
import { DashboardView } from "./features/DashboardView.tsx";
import { FounderStudioView } from "./features/FounderStudioView.tsx";
import { EmployeeFuelView, FuelView } from "./features/FuelView.tsx";
import { IntegrationsView } from "./features/IntegrationsView.tsx";
import { InventoryView } from "./features/InventoryView.tsx";
import { OcrScannerView } from "./features/OcrScannerView.tsx";
import { ReviewCenterView } from "./features/ReviewCenterView.tsx";
import { VaultView } from "./features/VaultView.tsx";
import { WorkforceView } from "./features/WorkforceView.tsx";
import { flushOfflineAttendancePunches, getQueuedAttendancePunches } from "./platform/device.ts";

interface MeResponse {
  user: { id: string; email: string; displayName: string; isPlatformAdmin: boolean };
  activeOrganizationId: string | null;
  activeRole: string | null;
  accessibleLocations: Array<{ id: string; code: string; name: string; inventoryAuthorityMode: string }>;
  memberships: Array<{ organizationId: string; organizationName: string; organizationSlug: string; role: string }>;
}

interface UrlState {
  tab: string;
  store: string;
  record: string;
  from: string;
  to: string;
}

function readUrlState(): UrlState {
  const params = new URLSearchParams(window.location.search);
  return {
    tab: params.get("tab") ?? "",
    store: params.get("store") ?? "",
    record: params.get("record") ?? "",
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
  };
}

function pushUrlState(next: UrlState) {
  const params = new URLSearchParams();
  if (next.tab) params.set("tab", next.tab);
  if (next.store) params.set("store", next.store);
  if (next.record) params.set("record", next.record);
  if (next.from) params.set("from", next.from);
  if (next.to) params.set("to", next.to);
  const qs = params.toString();
  const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
  if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
    window.history.pushState({}, "", nextUrl);
  }
}

const NAV_ICONS: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  ocr: Receipt,
  review: Inbox,
  fuel: Fuel,
  fuel_log: Fuel,
  vault: Folder,
  inventory: Package,
  workforce: Clock,
  integrations: Cable,
  founder: SlidersHorizontal,
  aiops: Bot,
};

function NavIcon({ name }: { name: string }) {
  const Icon = NAV_ICONS[name] ?? LayoutDashboard;
  return <Icon />;
}

interface NavCounts {
  inbox: number;
  fuel: number;
}

/** The only pages an employee account opens. */
const EMPLOYEE_TABS = ["workforce", "fuel_log"];

function getInitials(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "B") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function App() {
  const initialUrl = readUrlState();
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      return localStorage.getItem("bos-theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [me, setMe] = useState<MeResponse | null>(null);
  const [activeTab, setActiveTab] = useState(initialUrl.tab || "overview");
  const [selectedLocationId, setSelectedLocationId] = useState(initialUrl.store);
  const [selectedRecordId, setSelectedRecordId] = useState(initialUrl.record);
  const [dateFrom, setDateFrom] = useState(initialUrl.from);
  const [dateTo, setDateTo] = useState(initialUrl.to);
  const [returnedFromToday, setReturnedFromToday] = useState(false);
  const [showNewMenu, setShowNewMenu] = useState(false);

  const [loginError, setLoginError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [offlineCount, setOfflineCount] = useState(() => getQueuedAttendancePunches().length);
  const [syncNote, setSyncNote] = useState("");
  const [navCounts, setNavCounts] = useState<NavCounts>({ inbox: 0, fuel: 0 });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("bos-theme", theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    if (!showNewMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowNewMenu(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showNewMenu]);

  // Sync browser back/forward navigation with state
  useEffect(() => {
    const onPopState = () => {
      const st = readUrlState();
      if (st.tab) setActiveTab(st.tab);
      setSelectedLocationId(st.store);
      setSelectedRecordId(st.record);
      setDateFrom(st.from);
      setDateTo(st.to);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const updateRoute = useCallback(
    (patch: Partial<UrlState>) => {
      const next: UrlState = {
        tab: patch.tab ?? activeTab,
        store: patch.store ?? selectedLocationId,
        record: patch.record ?? selectedRecordId,
        from: patch.from ?? dateFrom,
        to: patch.to ?? dateTo,
      };
      setActiveTab(next.tab);
      setSelectedLocationId(next.store);
      setSelectedRecordId(next.record);
      setDateFrom(next.from);
      setDateTo(next.to);
      pushUrlState(next);
    },
    [activeTab, selectedLocationId, selectedRecordId, dateFrom, dateTo],
  );

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError("");
    try {
      const data = await apiRequest<{ accessToken: string }>("/auth/login", {
        method: "POST",
        body: { email, password },
      });
      setToken(data.accessToken);
    } catch (err) {
      setLoginError(errorText(err));
    }
  }

  async function quickDevLogin() {
    const devEmail = "owner@starmike-synth.local";
    const devPass = "BusinessOS-Dev-2026!";
    setEmail(devEmail);
    setPassword(devPass);
    setLoginError("");
    try {
      const data = await apiRequest<{ accessToken: string }>("/auth/login", {
        method: "POST",
        body: { email: devEmail, password: devPass },
      });
      setToken(data.accessToken);
    } catch (err) {
      setLoginError(errorText(err));
    }
  }

  useEffect(() => {
    if (!token) return;
    apiRequest<MeResponse>("/me", { token })
      .then((profile) => {
        setMe(profile);
        const urlState = readUrlState();
        const allowedStore =
          urlState.store && profile.accessibleLocations.some((l) => l.id === urlState.store)
            ? urlState.store
            : "";

        let nextTab = urlState.tab;
        if (!nextTab) {
          if (profile.user.isPlatformAdmin && !profile.activeOrganizationId) nextTab = "founder";
          else if (profile.activeRole === "employee") nextTab = "workforce";
          else nextTab = "overview";
        }
        if (profile.activeRole === "employee" && !EMPLOYEE_TABS.includes(nextTab)) {
          nextTab = "workforce";
        }

        setSelectedLocationId(allowedStore);
        setActiveTab(nextTab);
        pushUrlState({ tab: nextTab, store: allowedStore, record: urlState.record, from: urlState.from, to: urlState.to });
      })
      .catch((err) => setLoginError(errorText(err)));
  }, [token]);

  useEffect(() => {
    if (!token || !me?.activeOrganizationId || me.activeRole === "employee") return;
    apiRequest<{ kpis: { inboxPendingCount?: number; fuelFlagsCount?: number } }>("/dashboard/overview", { token })
      .then((res) => setNavCounts({ inbox: res.kpis.inboxPendingCount ?? 0, fuel: res.kpis.fuelFlagsCount ?? 0 }))
      .catch(() => setNavCounts({ inbox: 0, fuel: 0 }));
  }, [token, me, activeTab, refreshTick]);

  async function switchOrganization(orgId: string) {
    try {
      const res = await apiRequest<{ accessToken: string }>("/auth/switch-organization", {
        token,
        method: "POST",
        body: { organizationId: orgId },
      });
      setToken(res.accessToken);
      updateRoute({ store: "", record: "" });
    } catch (err) {
      setLoginError(errorText(err));
    }
  }

  if (!token || !me) {
    return (
      <div className="login-shell">
        <button
          type="button"
          className="btn btn-sm login-theme-btn"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          {theme === "dark" ? "Light" : "Dark"}
        </button>

        <div className="login-grid">
          <section className="login-showcase">
            <div className="login-eyebrow">
              <FileSpreadsheet size={14} />
              <span>Bookkeeping &amp; Multi-Store Operations</span>
            </div>
            <h2 className="login-hero-title">Simple, visual books for every store, receipt, and fuel load.</h2>
            <p className="login-hero-sub">
              Snap or drop PDF invoices, match vendor charges against delivery-day pricing, post bills and inventory in one click, and see every store at a glance.
            </p>
            <div className="login-feature-grid">
              <div className="login-feature-pill">
                <Receipt />
                <div>
                  <strong>Receipt &amp; Invoice OCR</strong>
                  <span>Read tables &amp; post to books fast</span>
                </div>
              </div>
              <div className="login-feature-pill">
                <Fuel />
                <div>
                  <strong>Fuel Price Audit</strong>
                  <span>Catch overcharges &amp; claim credits</span>
                </div>
              </div>
              <div className="login-feature-pill">
                <Package />
                <div>
                  <strong>Inventory &amp; Stock</strong>
                  <span>Auto-receive items from scans</span>
                </div>
              </div>
              <div className="login-feature-pill">
                <ShieldCheck />
                <div>
                  <strong>Bills &amp; Compliance</strong>
                  <span>Clear calendars &amp; vendor due dates</span>
                </div>
              </div>
            </div>
          </section>

          <main className="login-card">
            <div className="brand-lockup">
              <div className="brand-mark">B</div>
              <span>BusinessOS Books</span>
            </div>
            <h1>Sign in</h1>
            <p className="muted" style={{ margin: "0 0 1.25rem" }}>
              Use your work email and password.
            </p>

            {loginError && (
              <div role="alert" className="alert-banner error">
                {loginError}
              </div>
            )}

            <form onSubmit={handleLogin} style={{ display: "grid", gap: "0.85rem" }}>
              <label>
                Email
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
              </label>
              <label>
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </label>
              <button type="submit" className="btn btn-primary" style={{ marginTop: "0.35rem", minHeight: 42 }}>
                Sign in
              </button>
              {import.meta.env.DEV ? (
                <button type="button" className="btn" style={{ minHeight: 40 }} onClick={() => void quickDevLogin()}>
                  <Sparkles size={15} />
                  Quick Dev Sign-In (Owner)
                </button>
              ) : null}
            </form>
          </main>
        </div>
      </div>
    );
  }

  const isEmployee = me.activeRole === "employee";
  const hasTenantScope = Boolean(me.activeOrganizationId);
  const activeOrgName =
    me.memberships.find((m) => m.organizationId === me.activeOrganizationId)?.organizationName ?? "Platform Admin";

  const manager = hasTenantScope && !isEmployee;
  const navItems: Array<{ key: string; label: string; count?: number; alert?: boolean; section?: string }> = [
    ...(manager
      ? [
          { key: "overview", label: "Business Overview" },
          { key: "ocr", label: "Receipts & OCR", section: "Bookkeeping" },
          { key: "fuel", label: "Fuel Audit", count: navCounts.fuel, alert: navCounts.fuel > 0, section: "Bookkeeping" },
          { key: "vault", label: "Bills & Renewals", section: "Bookkeeping" },
          { key: "inventory", label: "Inventory & Stock", section: "Bookkeeping" },
          { key: "review", label: "Document Inbox", count: navCounts.inbox, section: "Bookkeeping" },
        ]
      : []),
    ...(hasTenantScope ? [{ key: "workforce", label: isEmployee ? "My shifts" : "Workforce", section: manager ? "Operations" : undefined }] : []),
    ...(hasTenantScope && isEmployee ? [{ key: "fuel_log", label: "Fuel delivery" }] : []),
    ...(manager ? [{ key: "integrations", label: "Connections", section: "Operations" }] : []),
    ...(me.user.isPlatformAdmin ? [{ key: "founder", label: "Customize", section: "Admin" }] : []),
    ...(me.user.isPlatformAdmin ? [{ key: "aiops", label: "Rules and AI", section: "Admin" }] : []),
  ];

  function openRecordFromToday(targetTab: string, recordId: string, locationId?: string | null) {
    setReturnedFromToday(true);
    updateRoute({
      tab: targetTab,
      record: recordId,
      ...(locationId ? { store: locationId } : {}),
    });
  }

  function launchQuickDestination(tab: string) {
    setShowNewMenu(false);
    setReturnedFromToday(false);
    updateRoute({ tab, record: "" });
  }

  const roleLabel = me.user.isPlatformAdmin ? "Admin" : isEmployee ? "Team member" : (me.activeRole ?? "").replace(/_/g, " ");
  const activeNavLabel = navItems.find((item) => item.key === activeTab)?.label ?? "Workspace";

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Main menu">
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <div className="brand-mark">{getInitials(activeOrgName)}</div>
            <div style={{ minWidth: 0 }}>
              <div className="sidebar-org-name">{activeOrgName}</div>
              <div className="sidebar-org-sub">
                <span className="live-dot" />
                <span>BusinessOS Books</span>
              </div>
            </div>
          </div>

          {manager && (
            <button type="button" className="qb-new-btn" onClick={() => setShowNewMenu(true)}>
              <Plus />
              <span>New</span>
            </button>
          )}

          {navItems.map((item, i) => (
            <div key={item.key}>
              {item.section && navItems[i - 1]?.section !== item.section && <div className="nav-section-label">{item.section}</div>}
              <button
                type="button"
                className={`nav-btn ${activeTab === item.key ? "active" : ""}`}
                onClick={() => {
                  setReturnedFromToday(false);
                  updateRoute({ tab: item.key, record: "" });
                }}
              >
                <NavIcon name={item.key} />
                <span>{item.label}</span>
                {item.count ? <span className={`nav-count ${item.alert ? "alert" : ""}`}>{item.count}</span> : null}
              </button>
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <div className="avatar-circle">{getInitials(me.user.displayName)}</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: "0.82rem", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {me.user.displayName}
            </div>
            <div style={{ fontSize: "0.72rem", color: "#8c97a6", textTransform: "capitalize" }}>{roleLabel}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => {
              setToken("");
              setMe(null);
            }}
          >
            <LogOut />
          </button>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <div className="topbar-controls">
            <span className="topbar-crumb hide-on-mobile">
              <NavIcon name={activeTab} />
              <span>{activeNavLabel}</span>
            </span>

            {me.memberships.length > 1 && (
              <select aria-label="Company" value={me.activeOrganizationId ?? ""} onChange={(e) => switchOrganization(e.target.value)}>
                {me.memberships.map((m) => (
                  <option key={m.organizationId} value={m.organizationId}>
                    {m.organizationName}
                  </option>
                ))}
              </select>
            )}
            {hasTenantScope && (
              <select aria-label="Store" value={selectedLocationId} onChange={(e) => updateRoute({ store: e.target.value })}>
                <option value="">All stores ({me.accessibleLocations.length})</option>
                {me.accessibleLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {storeLabel(loc)}
                  </option>
                ))}
              </select>
            )}
            {hasTenantScope && !isEmployee && activeTab === "overview" && (
              <>
                <input type="date" aria-label="From date" value={dateFrom} onChange={(e) => updateRoute({ from: e.target.value })} />
                <input type="date" aria-label="To date" value={dateTo} onChange={(e) => updateRoute({ to: e.target.value })} />
              </>
            )}
          </div>

          <div className="topbar-controls">
            {syncNote && (
              <span className="small muted" role="status">
                {syncNote}
              </span>
            )}
            {offlineCount > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const res = await flushOfflineAttendancePunches(token);
                  setOfflineCount(res.remaining);
                  const parts = [
                    res.synced > 0 ? `${res.synced} sent.` : "",
                    res.remaining > 0 ? `${res.remaining} still waiting for a connection.` : "",
                    res.refused.length > 0 ? `${res.refused.length} not accepted: ${res.refused[0]}` : "",
                  ];
                  setSyncNote(parts.filter(Boolean).join(" "));
                  if (res.synced > 0) setRefreshTick((n) => n + 1);
                }}
              >
                Send {offlineCount} saved clock {offlineCount === 1 ? "punch" : "punches"}
              </button>
            )}
            {manager && activeTab !== "ocr" && (
              <button type="button" className="btn btn-sm btn-primary hide-on-mobile" onClick={() => launchQuickDestination("ocr")}>
                <ScanText />
                <span>Scan Receipt</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            >
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            <button
              type="button"
              className="btn btn-sm hide-on-mobile"
              onClick={() => {
                setToken("");
                setMe(null);
              }}
            >
              Sign out
            </button>
          </div>
        </header>

        <main className="content" key={`${activeTab}-${refreshTick}`}>
          {returnedFromToday && activeTab !== "overview" && (
            <div style={{ marginBottom: "0.75rem" }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setReturnedFromToday(false);
                  updateRoute({ tab: "overview", record: "" });
                }}
              >
                <ArrowLeft />
                Back to Business Overview
              </button>
            </div>
          )}

          {activeTab === "review" && hasTenantScope && (
            <ReviewCenterView
              token={token}
              locations={me.accessibleLocations}
              onNavigate={(tab) => updateRoute({ tab, record: "" })}
              selectedLocationId={selectedLocationId}
              selectedRecordId={selectedRecordId}
              onSelectRecord={(recId) => updateRoute({ record: recId })}
            />
          )}
          {activeTab === "overview" && hasTenantScope && (
            <DashboardView
              token={token}
              orgName={activeOrgName}
              selectedLocationId={selectedLocationId}
              dateFrom={dateFrom}
              dateTo={dateTo}
              onOpenRecord={openRecordFromToday}
              onNavigate={(tab) => updateRoute({ tab, record: "" })}
            />
          )}
          {activeTab === "vault" && hasTenantScope && (
            <VaultView
              token={token}
              locations={me.accessibleLocations}
              selectedLocationId={selectedLocationId}
              selectedRecordId={selectedRecordId}
            />
          )}
          {activeTab === "fuel" && hasTenantScope && (
            <FuelView
              token={token}
              locations={me.accessibleLocations}
              selectedLocationId={selectedLocationId}
              selectedRecordId={selectedRecordId}
            />
          )}
          {activeTab === "fuel_log" && hasTenantScope && isEmployee && (
            <EmployeeFuelView token={token} locations={me.accessibleLocations} selectedLocationId={selectedLocationId} />
          )}
          {activeTab === "inventory" && hasTenantScope && (
            <InventoryView
              token={token}
              locations={me.accessibleLocations}
              selectedLocationId={selectedLocationId}
              selectedRecordId={selectedRecordId}
            />
          )}
          {activeTab === "ocr" && hasTenantScope && (
            <OcrScannerView
              token={token}
              locations={me.accessibleLocations}
              selectedLocationId={selectedLocationId}
              selectedRecordId={selectedRecordId}
              onSelectRecord={(recId) => updateRoute({ record: recId })}
              onNavigate={(tab) => updateRoute({ tab, record: "" })}
            />
          )}
          {activeTab === "workforce" && hasTenantScope && (
            <WorkforceView
              token={token}
              locations={me.accessibleLocations}
              selectedLocationId={selectedLocationId}
              activeRole={me.activeRole}
              userDisplayName={me.user.displayName}
              onOfflineQueueChange={setOfflineCount}
            />
          )}
          {activeTab === "integrations" && hasTenantScope && <IntegrationsView token={token} />}
          {activeTab === "founder" && me.user.isPlatformAdmin && <FounderStudioView token={token} />}
          {activeTab === "aiops" && me.user.isPlatformAdmin && <AiOpsWorkflowView token={token} />}
        </main>
      </div>

      {showNewMenu && (
        <div className="qb-new-menu-backdrop" onClick={() => setShowNewMenu(false)}>
          <div className="qb-new-menu" role="dialog" aria-label="Create or record" onClick={(e) => e.stopPropagation()}>
            <div className="qb-new-menu-head">
              <div>
                <strong style={{ fontSize: "1rem" }}>What would you like to record?</strong>
                <div className="small muted">Jump straight into any BusinessOS accounting or store workflow.</div>
              </div>
              <button type="button" className="btn btn-sm btn-ghost" aria-label="Close" onClick={() => setShowNewMenu(false)}>
                <X />
              </button>
            </div>
            <div className="qb-new-menu-cols">
              <div>
                <div className="qb-new-col-title">Receipts &amp; Bills</div>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("ocr")}>
                  <Receipt />
                  <div>
                    <strong>Scan Receipt or Invoice</strong>
                    <span>Upload PDF or photo into OCR ledger</span>
                  </div>
                </button>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("vault")}>
                  <Folder />
                  <div>
                    <strong>Bill or License Due Date</strong>
                    <span>Track utility bills, permits &amp; renewals</span>
                  </div>
                </button>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("review")}>
                  <Inbox />
                  <div>
                    <strong>Document Inbox</strong>
                    <span>Check uploaded email &amp; file packets</span>
                  </div>
                </button>
              </div>

              <div>
                <div className="qb-new-col-title">Fuel &amp; Inventory</div>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("fuel")}>
                  <Fuel />
                  <div>
                    <strong>Fuel Delivery / Invoice</strong>
                    <span>Log BOL gallons or check vendor pricing</span>
                  </div>
                </button>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("inventory")}>
                  <Package />
                  <div>
                    <strong>Receive Merchandise Stock</strong>
                    <span>Enter stock receipts &amp; adjust counts</span>
                  </div>
                </button>
              </div>

              <div>
                <div className="qb-new-col-title">Operations</div>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("workforce")}>
                  <Clock />
                  <div>
                    <strong>Shifts &amp; Time Cards</strong>
                    <span>See who is clocked in &amp; attendance</span>
                  </div>
                </button>
                <button type="button" className="qb-new-link" onClick={() => launchQuickDestination("integrations")}>
                  <Cable />
                  <div>
                    <strong>Email &amp; Sync Feeds</strong>
                    <span>Connect vendor invoice forwarding</span>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {hasTenantScope && !isEmployee && (
        <ChatbotDrawer
          token={token}
          selectedLocationId={selectedLocationId}
          onNavigate={(tab, recId) => updateRoute({ tab, record: recId ?? "" })}
          onDataUpdated={() => setRefreshTick((n) => n + 1)}
        />
      )}

      <nav className="mobile-nav" aria-label="Menu">
        {navItems.slice(0, 5).map((item) => (
          <button
            key={item.key}
            type="button"
            className={activeTab === item.key ? "active" : ""}
            onClick={() => updateRoute({ tab: item.key, record: "" })}
          >
            <NavIcon name={item.key} />
            <span>{item.label.split(" ")[0]}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
