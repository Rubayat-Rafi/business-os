import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api.ts";

interface Receipt {
  id: string;
  referenceNumber: string;
  locationId: string;
  status: string;
  lines: Array<{ id: string; receivedQuantity: string; receivedUnit: string; product: { name: string } }>;
}

export function ReceivingView({ token, selectedLocationId, onConfirmed }: {
  token: string;
  selectedLocationId: string;
  onConfirmed: () => void;
}) {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setReceipts(await apiRequest<Receipt[]>("/inventory/receipts", { token }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  async function confirm(id: string) {
    setBusy(id);
    setError("");
    try {
      await apiRequest(`/inventory/receipts/${id}/confirm`, { token, method: "POST" });
      await load();
      onConfirmed();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(null); }
  }
  const visible = receipts.filter((receipt) => receipt.status === "draft" && (!selectedLocationId || receipt.locationId === selectedLocationId));
  return <section className="card">
    <h2 className="card-title">Awaiting physical receiving</h2>
    {error && <div role="alert" className="alert-banner error">{error}</div>}
    {visible.length === 0 && <p>No draft receipts in the selected stores.</p>}
    {visible.map((receipt) => <article key={receipt.id} className="card">
      <h3>{receipt.referenceNumber}</h3>
      <ul>{receipt.lines.map((line) => <li key={line.id}>{line.product.name} — {line.receivedQuantity} {line.receivedUnit}</li>)}</ul>
      <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void confirm(receipt.id)}>
        {busy === receipt.id ? "Confirming…" : "Confirm these goods were received"}
      </button>
    </article>)}
  </section>;
}
