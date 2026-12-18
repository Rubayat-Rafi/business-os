import { useCallback, useEffect, useState } from "react";
import { Bot, Mail, MessageSquarePlus, Monitor, RefreshCw, Unplug } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { Badge, Empty, TableSkeleton, dateTime, type Tone } from "../components/ui.tsx";

interface IntegrationConn {
  id: string;
  category: string;
  providerKey: string;
  displayName: string;
  status: string;
  lastSyncAt: string | null;
  lastError?: string | null;
}

interface AdapterInfo {
  category: string;
  providerKey: string;
  isMock: boolean;
}

interface EmailConnRow {
  id: string;
  accountEmail: string;
  forwardingAddress: string | null;
  status: string;
  lastSyncAt?: string | null;
  lastError?: string | null;
}

interface EmailMessageRow {
  id: string;
  fromAddress: string;
  subject: string | null;
  receivedAtUtc: string;
  attachments: Array<{ id: string }>;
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

const CONN_STATUS: Record<string, { label: string; tone: Tone }> = {
  mock_ready: { label: "Practice data", tone: "warn" },
  connected: { label: "Connected", tone: "ok" },
  active: { label: "Connected", tone: "ok" },
  disconnected: { label: "Disconnected", tone: "neutral" },
  degraded: { label: "Having trouble", tone: "warn" },
  error: { label: "Not working", tone: "alert" },
};

const REQUEST_STATUS: Record<string, { label: string; tone: Tone }> = {
  submitted: { label: "Sent", tone: "info" },
  under_review: { label: "Being looked at", tone: "info" },
  approved: { label: "Approved", tone: "ok" },
  published: { label: "Done", tone: "ok" },
  rejected: { label: "Not done", tone: "alert" },
};

const MODULES: Record<string, string> = {
  fuel_delivery: "Fuel",
  document: "Bills and renewals",
  inventory_product: "Inventory",
  workforce_employee: "Workforce",
};

const REQUEST_TYPES: Record<string, string> = {
  new_field: "Add a field",
  rename_field: "Rename a field",
  layout_change: "Change a page or table",
  workflow_rule: "Change a rule",
  extraction_schema: "Read a new value from files",
};

function statusOf(map: Record<string, { label: string; tone: Tone }>, s: string) {
  return map[s] ?? { label: s.replace(/_/g, " "), tone: "neutral" as Tone };
}

function plainName(name: string): string {
  return name.replace(/\s*\((synthetic|mock)[^)]*\)\s*$/i, "");
}

export function IntegrationsView({ token }: { token: string }) {
  const [connections, setConnections] = useState<IntegrationConn[]>([]);
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [emailConns, setEmailConns] = useState<EmailConnRow[]>([]);
  const [emails, setEmails] = useState<EmailMessageRow[]>([]);
  const [requests, setRequests] = useState<ConfigRequestRow[]>([]);
  const [gmailEmail, setGmailEmail] = useState("");
  const [reqTitle, setReqTitle] = useState("");
  const [reqModule, setReqModule] = useState("fuel_delivery");
  const [reqType, setReqType] = useState("new_field");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [res, emailRes, reqRes] = await Promise.all([
        apiRequest<{ connections: IntegrationConn[]; availableMockAdapters?: AdapterInfo[] }>("/integrations", { token }),
        apiRequest<{ connections: EmailConnRow[]; recentMessages?: EmailMessageRow[] }>("/integrations/email", { token }),
        apiRequest<ConfigRequestRow[]>("/config-requests", { token }).catch(() => [] as ConfigRequestRow[]),
      ]);
      setConnections(res.connections);
      setAdapters(res.availableMockAdapters ?? []);
      setEmailConns(emailRes.connections);
      setEmails(emailRes.recentMessages ?? []);
      setRequests(reqRes);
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

  async function act(key: string, fn: () => Promise<string>) {
    setError("");
    setMessage("");
    setBusy(key);
    try {
      setMessage(await fn());
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  const testConn = (c: IntegrationConn) =>
    act(c.id, async () => {
      const res = await apiRequest<{ ok?: boolean; isMock?: boolean; message?: string }>(`/integrations/${c.id}/test`, { token, method: "POST" });
      if (res.isMock) return `${plainName(c.displayName)} answered with practice data. No real register was contacted.`;
      return res.ok ? `${plainName(c.displayName)} answered.` : `${plainName(c.displayName)} did not answer.`;
    });

  const connectGmail = () =>
    act("gmail", async () => {
      const email = gmailEmail.trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error("Enter the email address of the inbox.");
      await apiRequest("/integrations/gmail/connect", { token, method: "POST", body: { accountEmail: email } });
      setGmailEmail("");
      return `${email} added in practice mode. BusinessOS has not signed in to Google.`;
    });

  const gmailAction = (ec: EmailConnRow, action: "sync" | "disconnect") =>
    act(`${ec.id}-${action}`, async () => {
      await apiRequest(`/integrations/gmail/${ec.id}/${action}`, { token, method: "POST", body: {} });
      return action === "sync" ? `${ec.accountEmail} checked.` : `${ec.accountEmail} disconnected.`;
    });

  const sendRequest = () =>
    act("request", async () => {
      if (reqTitle.trim().length < 3) throw new Error("Say what you need changed.");
      await apiRequest("/config-requests", {
        token,
        method: "POST",
        body: { moduleKey: reqModule, requestType: reqType, title: reqTitle.trim(), details: { submittedFrom: "connections_tab" } },
      });
      setReqTitle("");
      return "Sent. The admin sees it under Customize.";
    });

  const ai = adapters.find((a) => a.category === "ai");
  const posConns = connections.filter((c) => c.category === "pos");
  const otherConns = connections.filter((c) => c.category !== "pos");

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Connections</h1>
          <p className="page-subtitle">What BusinessOS reads from outside: store registers, email, and the AI reader.</p>
        </div>
      </div>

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

      <div className="card flush">
        <div className="card-header">
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <Monitor size={18} color="var(--primary)" />
            <div>
              <h3 className="card-title">Store registers</h3>
              <p className="card-sub">Sales and stock from the register. Until a live link is set up, import the register file under Inventory.</p>
            </div>
          </div>
        </div>
        {loading && [...posConns, ...otherConns].length === 0 ? (
          <TableSkeleton columns={4} rows={3} />
        ) : [...posConns, ...otherConns].length === 0 ? (
          <Empty title="No register connected">Ask the admin to add one when the register vendor gives access.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Status</th>
                  <th>Last read</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {[...posConns, ...otherConns].map((c) => {
                  const st = statusOf(CONN_STATUS, c.status);
                  return (
                    <tr key={c.id}>
                      <td style={{ fontWeight: 550 }}>{plainName(c.displayName)}</td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {c.lastError && <div className="small muted">{c.lastError}</div>}
                      </td>
                      <td>{c.lastSyncAt ? dateTime(c.lastSyncAt) : <span className="muted">Never</span>}</td>
                      <td className="num">
                        <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void testConn(c)}>
                          {busy === c.id ? "Testing..." : "Test"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card flush">
        <div className="card-header">
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <Mail size={18} color="var(--primary)" />
            <div>
              <h3 className="card-title">Email</h3>
              <p className="card-sub">Bills and invoices sent by email go to Inbox for a check. Gmail runs in practice mode until Google access is approved.</p>
            </div>
          </div>
        </div>
        <div style={{ padding: "1rem 1.25rem" }}>
          <div className="row">
            <input
              type="email"
              value={gmailEmail}
              onChange={(e) => setGmailEmail(e.target.value)}
              placeholder="bills@yourstore.com"
              style={{ maxWidth: 320 }}
              aria-label="Inbox email"
            />
            <button type="button" className="btn btn-sm" disabled={busy === "gmail"} onClick={() => void connectGmail()}>
              Add inbox in practice mode
            </button>
          </div>
        </div>
        {emailConns.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Inbox</th>
                  <th>Forward bills to</th>
                  <th>Status</th>
                  <th>Last checked</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {emailConns.map((ec) => {
                  const st = statusOf(CONN_STATUS, ec.status);
                  return (
                    <tr key={ec.id}>
                      <td style={{ fontWeight: 550 }}>{ec.accountEmail}</td>
                      <td className="small">{ec.forwardingAddress ?? <span className="muted">None</span>}</td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td>{ec.lastSyncAt ? dateTime(ec.lastSyncAt) : <span className="muted">Never</span>}</td>
                      <td className="num">
                        {ec.status !== "disconnected" && (
                          <div className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                            <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void gmailAction(ec, "sync")}>
                              <RefreshCw />
                              Check now
                            </button>
                            <button type="button" className="btn btn-sm btn-ghost" disabled={Boolean(busy)} onClick={() => void gmailAction(ec, "disconnect")}>
                              <Unplug />
                              Disconnect
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {emails.length > 0 && (
          <div style={{ padding: "0.75rem 1.25rem 1rem" }}>
            <p className="section-label">Recent emails</p>
            <div className="stack" style={{ gap: "0.4rem" }}>
              {emails.slice(0, 8).map((m) => (
                <div key={m.id} className="row between small">
                  <span>
                    <strong>{m.subject || "(no subject)"}</strong> <span className="muted">from {m.fromAddress}</span>
                  </span>
                  <span className="muted">
                    {m.attachments.length} file{m.attachments.length === 1 ? "" : "s"}, {dateTime(m.receivedAtUtc)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
          <Bot size={18} color="var(--primary)" style={{ marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <div className="row between">
              <h3 className="card-title" style={{ margin: 0 }}>
                AI reader
              </h3>
              <Badge tone={ai && !ai.isMock ? "ok" : "neutral"}>{ai && !ai.isMock ? "On" : "Off"}</Badge>
            </div>
            <p className="card-sub" style={{ marginTop: "0.35rem" }}>
              {ai && !ai.isMock
                ? "An AI model suggests values the local reader missed. Each suggestion is marked, and a person checks every value before it is saved."
                : "Files are read on this server with text reading and OCR. No file is sent to an AI service. The admin can turn the AI reader on with an API key."}
            </p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start", marginBottom: "0.85rem" }}>
          <MessageSquarePlus size={18} color="var(--primary)" style={{ marginTop: 2 }} />
          <div>
            <h3 className="card-title" style={{ margin: 0 }}>
              Ask for a change
            </h3>
            <p className="card-sub">A new field, a renamed column, or a new value to read from files. The admin sees it under Customize.</p>
          </div>
        </div>
        <div className="form-grid">
          <label>
            Page
            <select value={reqModule} onChange={(e) => setReqModule(e.target.value)}>
              {Object.entries(MODULES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            Kind of change
            <select value={reqType} onChange={(e) => setReqType(e.target.value)}>
              {Object.entries(REQUEST_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="span-2">
            What you need
            <input value={reqTitle} onChange={(e) => setReqTitle(e.target.value)} placeholder="Add a terminal code column" />
          </label>
        </div>
        <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: "0.75rem" }} disabled={busy === "request"} onClick={() => void sendRequest()}>
          Send
        </button>

        {requests.length > 0 && (
          <div className="table-wrap" style={{ marginTop: "1rem" }}>
            <table>
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Page</th>
                  <th>Kind</th>
                  <th>Status</th>
                  <th>Answer</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => {
                  const st = statusOf(REQUEST_STATUS, r.status);
                  return (
                    <tr key={r.id}>
                      <td style={{ fontWeight: 550 }}>{r.title}</td>
                      <td>{MODULES[r.moduleKey] ?? r.moduleKey}</td>
                      <td>{REQUEST_TYPES[r.requestType] ?? r.requestType}</td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td className="muted">{r.resolutionNote ?? ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
