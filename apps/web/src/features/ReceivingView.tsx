import { useCallback, useEffect, useState } from "react";
import { PackageCheck } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { Empty, TableSkeleton, count, shortDate } from "../components/ui.tsx";

interface Receipt {
  id: string;
  referenceNumber: string;
  locationId: string;
  status: string;
  createdAt?: string;
  lines: Array<{ id: string; receivedQuantity: string; receivedUnit: string; product: { name: string } }>;
}

/** Deliveries saved from Inbox that wait for someone at the store to say the goods arrived. */
export function ReceivingView({
  token,
  selectedLocationId,
  onConfirmed,
}: {
  token: string;
  selectedLocationId: string;
  onConfirmed: () => void;
}) {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setReceipts(await apiRequest<Receipt[]>("/inventory/receipts", { token }));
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

  async function confirm(r: Receipt) {
    setBusy(r.id);
    setError("");
    setMessage("");
    try {
      await apiRequest(`/inventory/receipts/${r.id}/confirm`, { token, method: "POST" });
      setMessage(`Delivery ${r.referenceNumber} received. Stock is updated.`);
      await load();
      onConfirmed();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  const visible = receipts.filter((r) => r.status === "draft" && (!selectedLocationId || r.locationId === selectedLocationId));

  return (
    <section className="card flush">
      <div className="card-header">
        <div>
          <h3 className="card-title">Waiting to be received</h3>
          <p className="card-sub">Check the goods against the list, then confirm. Stock goes up only after you confirm.</p>
        </div>
      </div>
      {(error || message) && (
        <div style={{ padding: "0.75rem 1.25rem 0" }}>
          {error && (
            <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
              {error}
            </div>
          )}
          {message && !error && (
            <div role="status" className="alert-banner ok" style={{ margin: 0 }}>
              {message}
            </div>
          )}
        </div>
      )}
      {loading && receipts.length === 0 ? (
        <TableSkeleton columns={2} rows={4} />
      ) : visible.length === 0 ? (
        <Empty title="Nothing waiting">Deliveries saved from Inbox show up here.</Empty>
      ) : (
        <div className="stack" style={{ padding: "1rem 1.25rem" }}>
          {visible.map((r) => (
            <div key={r.id} className="inline-edit-box" style={{ marginTop: 0 }}>
              <div className="row between">
                <div>
                  <strong>Delivery {r.referenceNumber}</strong>
                  {r.createdAt && <span className="small muted"> saved {shortDate(r.createdAt)}</span>}
                </div>
                <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void confirm(r)}>
                  <PackageCheck />
                  {busy === r.id ? "Saving..." : "Goods received"}
                </button>
              </div>
              <table style={{ marginTop: "0.5rem" }}>
                <tbody>
                  {r.lines.map((line) => (
                    <tr key={line.id}>
                      <td>{line.product.name}</td>
                      <td className="num">
                        {count(line.receivedQuantity, 2)} {line.receivedUnit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
