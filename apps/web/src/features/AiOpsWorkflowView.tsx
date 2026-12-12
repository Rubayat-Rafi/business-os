import { useEffect, useState } from "react";
import { apiRequest, errorText } from "../api.ts";

const TRIGGER_LABEL: Record<string, string> = {
  "obligation.due_soon": "a bill or renewal is due soon",
  "document.needs_review": "a file waits in Inbox",
  "fuel.discrepancy_verified": "a fuel overcharge is confirmed",
  "inventory.low_stock": "stock runs low",
};

interface AiMetricsResponse {
  provider: { activeName: string; isMock: boolean };
  queueDepth: Record<string, number>;
  failedOrDeadLetterCount: number;
  pendingReviewCount: number;
  oldestPendingReviewAgeSec: number;
  reviewCorrectionCount: number;
  modelUsageSummary: {
    totalCalls: number;
    mockCalls: number;
    liveCalls: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    avgLatencyMs: number;
  };
}

interface WorkflowListResponse {
  definitions: Array<{
    id: string;
    name: string;
    triggerType: string;
    status: string;
    actionSpec: Record<string, unknown>;
  }>;
  allowedTriggers: string[];
  allowedActions: string[];
}

export function AiOpsWorkflowView({ token }: { token: string }) {
  const [metrics, setMetrics] = useState<AiMetricsResponse | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowListResponse | null>(null);
  const [evalSummary, setEvalSummary] = useState<string>("");
  const [wfName, setWfName] = useState("Bill due soon alert");
  const [triggerType, setTriggerType] = useState("obligation.due_soon");
  const [actionType, setActionType] = useState("create_action_task");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function refresh() {
    setError("");
    try {
      const [m, w] = await Promise.all([
        apiRequest<AiMetricsResponse>("/admin/ai-metrics", { token }),
        apiRequest<WorkflowListResponse>("/workflows", { token }).catch(() => null),
      ]);
      setMetrics(m);
      setWorkflows(w);
    } catch (err) {
      setError(errorText(err));
    }
  }

  useEffect(() => {
    void refresh();
  }, [token]);

  async function runEvaluations() {
    setError("");
    try {
      const res = await apiRequest<{ sampleCount: number; overallAccuracy: number; providerName: string }>(
        "/admin/evaluations/run",
        { token, method: "POST" },
      );
      setEvalSummary(
        `Checked the reader on ${res.sampleCount} test file${res.sampleCount === 1 ? "" : "s"} with ${res.providerName}: ${Math.round(res.overallAccuracy * 100)}% of values right.`,
      );
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function createWorkflow(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiRequest("/workflows", {
        token,
        method: "POST",
        body: {
          name: wfName,
          triggerType,
          conditionSpec: { daysAhead: 45 },
          actionSpec: { actionType, severity: "high", titlePrefix: "Founder Rule" },
          status: "published",
        },
      });
      setNotice("Rule saved and turned on.");
      await refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h1 className="page-title" style={{ margin: 0 }}>Rules and AI</h1>
            <p style={{ margin: "0.25rem 0 0", color: "var(--muted)", fontSize: "0.85rem" }}>
              How the document reader is doing, and the automatic rules that create tasks and reminders. Only admins see this page.
            </p>
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" className="btn btn-sm" onClick={() => refresh()}>
              Refresh
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => runEvaluations()}>
              Test the reader
            </button>
          </div>
        </div>
        {error && <div className="alert-banner error">{error}</div>}
        {notice && <div className="alert-banner">{notice}</div>}
        {evalSummary && <div className="alert-banner">{evalSummary}</div>}
      </div>

      {metrics && (
        <div className="card" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "0.75rem" }}>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>AI reader</div>
            <strong>{metrics.provider.isMock ? "Off, local reading only" : `On, ${metrics.provider.activeName}`}</strong>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Waiting in Inbox</div>
            <strong>{metrics.pendingReviewCount}</strong>
            {metrics.pendingReviewCount > 0 && <span className="small muted"> oldest {Math.round(metrics.oldestPendingReviewAgeSec / 3600)} h</span>}
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Values fixed by a person</div>
            <strong>{metrics.reviewCorrectionCount}</strong>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>AI calls</div>
            <strong>{metrics.modelUsageSummary.totalCalls}</strong>
            {metrics.modelUsageSummary.totalCalls > 0 && <span className="small muted"> about {(metrics.modelUsageSummary.avgLatencyMs / 1000).toFixed(1)} s each</span>}
          </div>
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Add a rule</h3>
        <p className="card-sub" style={{ marginBottom: "0.75rem" }}>When something happens, BusinessOS does one fixed thing. Rules never move money.</p>
        <form onSubmit={createWorkflow} style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "end" }}>
          <label>
            Name
            <input value={wfName} onChange={(e) => setWfName(e.target.value)} required />
          </label>
          <label>
            When
            <select value={triggerType} onChange={(e) => setTriggerType(e.target.value)}>
              <option value="obligation.due_soon">A bill or renewal is due soon</option>
              <option value="document.needs_review">A file waits in Inbox</option>
              <option value="fuel.discrepancy_verified">A fuel overcharge is confirmed</option>
              <option value="inventory.low_stock">Stock runs low</option>
            </select>
          </label>
          <label>
            Then
            <select value={actionType} onChange={(e) => setActionType(e.target.value)}>
              <option value="create_action_task">Make a task</option>
              <option value="flag_attention">Show it on Today</option>
              <option value="schedule_reminder">Set a reminder</option>
            </select>
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            Save rule
          </button>
        </form>

        {workflows && (
          <div style={{ marginTop: "0.75rem", display: "grid", gap: "0.35rem" }}>
            {workflows.definitions.map((wf) => (
              <div key={wf.id} style={{ fontSize: "0.85rem" }}>
                <strong>{wf.name}</strong> <span className="muted">when {TRIGGER_LABEL[wf.triggerType] ?? wf.triggerType}</span>{" "}
                <span className={`badge ${wf.status === "published" || wf.status === "active" ? "ok" : ""}`}>{wf.status === "published" || wf.status === "active" ? "On" : wf.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
