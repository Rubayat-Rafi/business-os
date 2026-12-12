import { useEffect, useState } from "react";
import { apiRequest } from "../api.ts";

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
  const [wfName, setWfName] = useState("Due Obligations High-Priority Alert");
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
      setError(err instanceof Error ? err.message : String(err));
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
        `Evaluated ${res.sampleCount} fixture(s) via ${res.providerName}: ${Math.round(res.overallAccuracy * 100)}% accuracy.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setNotice("Workflow rule created and published.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h2 style={{ margin: 0 }}>AI Operations &amp; Workflow Rules (Founder Only)</h2>
            <p style={{ margin: "0.25rem 0 0", color: "var(--muted)", fontSize: "0.85rem" }}>
              Queue depth, extraction latency/token usage, golden evaluation benchmarks, and allowlisted automation rules.
            </p>
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" className="btn btn-sm" onClick={() => refresh()}>
              Refresh
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => runEvaluations()}>
              Run Evaluations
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
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Active AI Provider</div>
            <strong>{metrics.provider.activeName}</strong> ({metrics.provider.isMock ? "Mock" : "Live"})
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Pending Reviews</div>
            <strong>{metrics.pendingReviewCount}</strong> (oldest {metrics.oldestPendingReviewAgeSec}s)
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Human Corrections</div>
            <strong>{metrics.reviewCorrectionCount}</strong>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>Model Calls / Latency</div>
            <strong>{metrics.modelUsageSummary.totalCalls}</strong> calls · {metrics.modelUsageSummary.avgLatencyMs}ms avg
          </div>
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Author New Workflow Rule (Allowlisted Triggers &amp; Actions)</h3>
        <form onSubmit={createWorkflow} style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "end" }}>
          <label>
            Rule Name
            <input value={wfName} onChange={(e) => setWfName(e.target.value)} required />
          </label>
          <label>
            Trigger
            <select value={triggerType} onChange={(e) => setTriggerType(e.target.value)}>
              <option value="obligation.due_soon">obligation.due_soon</option>
              <option value="document.needs_review">document.needs_review</option>
              <option value="fuel.discrepancy_verified">fuel.discrepancy_verified</option>
              <option value="inventory.low_stock">inventory.low_stock</option>
            </select>
          </label>
          <label>
            Action
            <select value={actionType} onChange={(e) => setActionType(e.target.value)}>
              <option value="create_action_task">create_action_task</option>
              <option value="flag_attention">flag_attention</option>
              <option value="schedule_reminder">schedule_reminder</option>
            </select>
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            Create Rule
          </button>
        </form>

        {workflows && (
          <div style={{ marginTop: "0.75rem", display: "grid", gap: "0.35rem" }}>
            {workflows.definitions.map((wf) => (
              <div key={wf.id} style={{ fontSize: "0.85rem" }}>
                <strong>{wf.name}</strong> · trigger <code>{wf.triggerType}</code> · status <span className="badge">{wf.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
