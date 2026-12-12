import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api.ts";

interface IntegrationConn {
  id: string;
  category: string;
  providerKey: string;
  displayName: string;
  status: string;
  lastSyncAt: string | null;
}

interface EmailConnRow {
  id: string;
  accountEmail: string;
  forwardingAddress: string | null;
  status: string;
  historyCursor: string | null;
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

export function IntegrationsView({ token }: { token: string }) {
  const [connections, setConnections] = useState<IntegrationConn[]>([]);
  const [emailConns, setEmailConns] = useState<EmailConnRow[]>([]);
  const [requests, setRequests] = useState<ConfigRequestRow[]>([]);
  const [gmailEmail, setGmailEmail] = useState("ap-ops@starmike-synth.local");
  const [testResult, setTestResult] = useState("");
  const [reqTitle, setReqTitle] = useState("");
  const [reqModule, setReqModule] = useState("fuel_delivery");
  const [reqType, setReqType] = useState<"new_field" | "rename_field" | "layout_change" | "workflow_rule" | "extraction_schema">("new_field");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [res, emailRes, reqRes] = await Promise.all([
        apiRequest<{ connections: IntegrationConn[] }>("/integrations", { token }),
        apiRequest<{ connections: EmailConnRow[] }>("/integrations/email", { token }),
        apiRequest<ConfigRequestRow[]>("/config-requests", { token }).catch(() => [] as ConfigRequestRow[]),
      ]);
      setConnections(res.connections);
      setEmailConns(emailRes.connections);
      setRequests(reqRes);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function testConn(id: string) {
    setError("");
    try {
      const res = await apiRequest<{ message: string }>(`/integrations/${id}/test`, { token, method: "POST" });
      setTestResult(res.message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function connectGmail(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiRequest("/integrations/gmail/connect", {
        token,
        method: "POST",
        body: { accountEmail: gmailEmail },
      });
      setTestResult(`Connected mock Gmail inbox ${gmailEmail}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function syncOrDisconnectGmail(id: string, action: "sync" | "disconnect") {
    setError("");
    try {
      await apiRequest(`/integrations/gmail/${id}/${action}`, { token, method: "POST", body: {} });
      setTestResult(`Gmail connection ${action} completed.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function submitConfigRequest(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiRequest("/config-requests", {
        token,
        method: "POST",
        body: {
          moduleKey: reqModule,
          requestType: reqType,
          title: reqTitle,
          details: { submittedFrom: "connections_tab" },
        },
      });
      setReqTitle("");
      setTestResult("Customization request sent to the Founder Studio queue.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Connections &amp; Customization Requests</h1>
          <p className="page-subtitle">Manage mock/external POS &amp; email connectors and track app customization requests.</p>
        </div>
      </div>

      {testResult && <div className="alert-banner">{testResult}</div>}
      {error && <div role="alert" className="alert-banner error">{error}</div>}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Registered Connectors (Mock Fixtures Until Vendor Credentials Added)</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Display Name</th>
                <th>Category</th>
                <th>Provider</th>
                <th>Status</th>
                <th>Last Sync</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {connections.map((c) => (
                <tr key={c.id}>
                  <td>{c.displayName}</td>
                  <td>{c.category}</td>
                  <td><code>{c.providerKey}</code></td>
                  <td><span className="badge badge-medium">{c.status}</span></td>
                  <td>{c.lastSyncAt ? new Date(c.lastSyncAt).toLocaleString() : "Never"}</td>
                  <td>
                    <button type="button" className="btn btn-sm" onClick={() => void testConn(c.id)}>
                      Test Adapter
                    </button>
                  </td>
                </tr>
              ))}
              {connections.length === 0 && (
                <tr><td colSpan={6} className="muted-cell">No external connectors registered.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Email Intake &amp; Forwarding Automation (Mock Gmail OAuth)</h3>
        <form onSubmit={connectGmail} style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem", flexWrap: "wrap" }}>
          <input value={gmailEmail} onChange={(e) => setGmailEmail(e.target.value)} type="email" required style={{ maxWidth: "320px" }} />
          <button type="submit" className="btn btn-primary btn-sm">Connect Gmail (Mock)</button>
        </form>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Inbox Email</th>
                <th>Forwarding Address</th>
                <th>Cursor</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {emailConns.map((ec) => (
                <tr key={ec.id}>
                  <td>{ec.accountEmail}</td>
                  <td><code>{ec.forwardingAddress ?? "-"}</code></td>
                  <td><code>{ec.historyCursor ?? "-"}</code></td>
                  <td><span className="badge badge-medium">{ec.status}</span></td>
                  <td style={{ display: "flex", gap: "0.35rem" }}>
                    <button type="button" className="btn btn-sm" onClick={() => void syncOrDisconnectGmail(ec.id, "sync")}>Sync</button>
                    <button type="button" className="btn btn-sm" onClick={() => void syncOrDisconnectGmail(ec.id, "disconnect")}>Disconnect</button>
                  </td>
                </tr>
              ))}
              {emailConns.length === 0 && (
                <tr><td colSpan={5} className="muted-cell">No email forwarding connections configured yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Request Application Customization (Reviewed by Founder)</h3>
        <form onSubmit={submitConfigRequest} className="form-grid" style={{ marginBottom: "1rem" }}>
          <label>
            Module
            <select value={reqModule} onChange={(e) => setReqModule(e.target.value)}>
              <option value="fuel_delivery">Fuel Delivery &amp; Audit</option>
              <option value="document">Bills, Renewals &amp; Documents</option>
              <option value="inventory_product">Inventory &amp; POS</option>
              <option value="workforce_employee">Workforce &amp; Payroll</option>
            </select>
          </label>
          <label>
            Change Type
            <select value={reqType} onChange={(e) => setReqType(e.target.value as typeof reqType)}>
              <option value="new_field">Add Custom Field</option>
              <option value="rename_field">Rename Field / Label</option>
              <option value="layout_change">Form / Table / Today Layout</option>
              <option value="workflow_rule">Workflow Rule</option>
              <option value="extraction_schema">PDF Extraction Field</option>
            </select>
          </label>
          <label>
            Requested Change
            <input value={reqTitle} onChange={(e) => setReqTitle(e.target.value)} required placeholder="Add terminal code column" />
          </label>
          <button type="submit" className="btn btn-primary" style={{ alignSelf: "end" }}>
            Submit Request
          </button>
        </form>

        <h4 style={{ margin: "0.75rem 0 0.5rem" }}>Your Customization Request History</h4>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Module</th>
                <th>Type</th>
                <th>Request</th>
                <th>Status</th>
                <th>Founder Note</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => (
                <tr key={r.id}>
                  <td><code>{r.moduleKey}</code></td>
                  <td>{r.requestType}</td>
                  <td>{r.title}</td>
                  <td>
                    <span className={`badge ${r.status === "published" || r.status === "approved" ? "badge-low" : r.status === "rejected" ? "badge-high" : "badge-medium"}`}>
                      {r.status}
                    </span>
                  </td>
                  <td>{r.resolutionNote || "-"}</td>
                </tr>
              ))}
              {requests.length === 0 && (
                <tr><td colSpan={5} className="muted-cell">No customization requests submitted yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
