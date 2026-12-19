import { PriceNoticePaste } from "./PriceNoticePaste.tsx";
import { FuelDifferences, type MeasurementLine } from "./FuelDifferences.tsx";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, ChevronDown, ChevronRight, ExternalLink, FileText, Image, Plus, RefreshCw, Tag, Trash2, Truck, Upload } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { SegmentedMeterBar } from "../components/Charts.tsx";
import { PdfDropSave, UPLOAD_ACCEPT, fileToBase64, inferMimeType } from "../components/PdfDropSave.tsx";
import { SourcePreviewPanel } from "../components/SourcePreviewPanel.tsx";
import {
  Badge,
  Empty,
  Sheet,
  TableSkeleton,
  daysAgo,
  gallons,
  money,
  pricePerGallon,
  shortDate,
  storeLabel,
  todayLocal,
  type Tone,
} from "../components/ui.tsx";

type LineState =
  | "waiting_for_invoice"
  | "needs_day_price"
  | "matches"
  | "billed_less"
  | "possible_overcharge"
  | "overcharge_confirmed"
  | "disputed"
  | "credit_requested"
  | "resolved"
  | "credit_received"
  | "no_delivery"
  | "needs_review";

interface BoardLine {
  deliveryId: string | null;
  grade: string;
  deliveredGallons: string | null;
  dayPrice: string | null;
  dayPriceSource: { kind: string; name: string | null; url: string | null } | null;
  invoice: { id: string; number: string; date: string; lineId: string; gallons: string; unitPrice: string; amount: string } | null;
  check: {
    id: string;
    status: string;
    outcome: string | null;
    difference: string;
    pricePerGallonDifference: string;
    gallonDifference: string;
    priceDateMatch: { date: string; daysFromDelivery: number; price: string } | null;
    explanation: string;
    possibleOvercharge: string;
    confirmedOvercharge: string;
    recovered: string;
  } | null;
  receipt?: MeasurementLine["receipt"];
  receiptComparison?: MeasurementLine["receiptComparison"];
  state: LineState;
}

interface Load {
  key: string;
  ticket: string | null;
  location: { id: string; code: string; name: string };
  supplier: { id: string; name: string } | null;
  deliveredAt: string | null;
  deliveryDate: string | null;
  lines: BoardLine[];
  state: LineState;
  invoiceNumbers: string[];
  totalGallons: string;
  possibleOvercharge: string;
  ticketDocumentId: string | null;
}

interface Board {
  from: string;
  to: string;
  summary: {
    loads: number;
    waitingForInvoice: number;
    possibleOverchargeCount: number;
    possibleOverchargeAmount: string;
    confirmedOverchargeAmount: string;
    recoveredAmount: string;
    needsDayPrice: number;
    noDelivery: number;
    matches: number;
  };
  loads: Load[];
}

interface DayPrice {
  id: string;
  date: string;
  grade: string;
  price: string;
  supplier: { id: string; name: string } | null;
  location: { id: string; code: string; name: string } | null;
  sourceName: string | null;
  sourceUrl: string | null;
  note: string | null;
  usedByCheck: boolean;
}

interface Supplier {
  id: string;
  name: string;
}

type LocationRow = { id: string; code: string; name: string };

const STATE: Record<LineState, { label: string; tone: Tone }> = {
  possible_overcharge: { label: "Possible overcharge", tone: "alert" },
  overcharge_confirmed: { label: "Overcharge confirmed", tone: "alert" },
  disputed: { label: "Disputed with vendor", tone: "warn" },
  credit_requested: { label: "Credit requested", tone: "warn" },
  needs_day_price: { label: "Needs day price", tone: "warn" },
  no_delivery: { label: "No delivery logged", tone: "warn" },
  needs_review: { label: "Check by hand", tone: "warn" },
  waiting_for_invoice: { label: "Waiting for invoice", tone: "info" },
  billed_less: { label: "Billed less", tone: "ok" },
  resolved: { label: "Marked fine", tone: "ok" },
  credit_received: { label: "Credit received", tone: "ok" },
  matches: { label: "Matches", tone: "ok" },
};

const ATTENTION: LineState[] = [
  "possible_overcharge",
  "overcharge_confirmed",
  "disputed",
  "credit_requested",
  "needs_day_price",
  "no_delivery",
  "needs_review",
];
const DONE: LineState[] = ["matches", "billed_less", "resolved", "credit_received"];

const GRADES = ["Regular", "Midgrade", "Premium", "Premium non-ethanol", "Regular non-ethanol", "Dyed diesel", "Diesel", "E85", "Kerosene"];

type Filter = "all" | "attention" | "waiting" | "done";

type SheetState =
  | null
  | { kind: "delivery" }
  | { kind: "invoice"; preset?: InvoicePreset }
  | { kind: "price"; preset?: PricePreset }
  | { kind: "ticket"; documentId: string; title: string };

interface InvoicePreset {
  locationId?: string;
  supplierName?: string;
  ticket?: string;
  deliveryDate?: string;
  lines?: Array<{ grade: string; gallons: string }>;
}

interface PricePreset {
  date?: string;
  grade?: string;
  supplierName?: string;
  locationId?: string;
}

export function FuelView({
  token,
  locations,
  selectedLocationId,
  selectedRecordId,
}: {
  token: string;
  locations: LocationRow[];
  selectedLocationId: string;
  selectedRecordId: string;
}) {
  const [tab, setTab] = useState<"loads" | "prices" | "differences">("differences");
  const [board, setBoard] = useState<Board | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<SheetState>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const qs = new URLSearchParams();
    if (selectedLocationId) qs.set("locationId", selectedLocationId);
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
    try {
      const [b, s] = await Promise.all([
        apiRequest<Board>(`/fuel/board?${qs.toString()}`, { token }),
        apiRequest<Supplier[]>("/fuel/suppliers", { token }).catch(() => [] as Supplier[]),
      ]);
      setBoard(b);
      setSuppliers(s);
      setError("");
    } catch (err) {
      setError(errorText(err));
    }
  }, [token, selectedLocationId, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  // Opened from Today or the assistant: show that load open.
  useEffect(() => {
    if (!board || !selectedRecordId) return;
    const hit = board.loads.find((l) =>
      l.lines.some(
        (x) => x.check?.id === selectedRecordId || x.deliveryId === selectedRecordId || x.invoice?.id === selectedRecordId,
      ),
    );
    if (hit) {
      setTab("loads");
      setFilter("all");
      setExpanded((prev) => new Set(prev).add(hit.key));
      window.setTimeout(() => document.getElementById(`load-${hit.key}`)?.scrollIntoView({ block: "center" }), 100);
    }
  }, [board, selectedRecordId]);

  const rows = useMemo(() => {
    if (!board) return [];
    return board.loads.filter((l) => {
      if (filter === "attention") return ATTENTION.includes(l.state);
      if (filter === "waiting") return l.state === "waiting_for_invoice";
      if (filter === "done") return DONE.includes(l.state);
      return true;
    });
  }, [board, filter]);

  const waitingLines = useMemo(
    () =>
      (board?.loads ?? []).flatMap((l) =>
        l.lines
          .filter((x) => x.state === "waiting_for_invoice" && x.deliveryId)
          .map((x) => ({ load: l, line: x })),
      ),
    [board],
  );

  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    setError("");
    setNotice("");
    try {
      const message = await fn();
      setNotice(message);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  function review(checkId: string, action: string, extra: Record<string, string> = {}, message: string) {
    return run(`${checkId}:${action}`, async () => {
      await apiRequest(`/fuel/reconciliations/${checkId}/review`, { token, method: "POST", body: { action, ...extra } });
      return message;
    });
  }

  function recheck(invoiceId: string) {
    return run(`${invoiceId}:recheck`, async () => {
      await apiRequest(`/fuel/invoices/${invoiceId}/recheck`, { token, method: "POST", body: {} });
      return "Checked again.";
    });
  }

  function link(invoiceId: string, lineId: string, deliveryId: string) {
    return run(`${lineId}:link`, async () => {
      await apiRequest(`/fuel/invoices/${invoiceId}/lines/${lineId}/link`, { token, method: "POST", body: { deliveryId } });
      return "Invoice line linked to the delivery and checked.";
    });
  }

  const s = board?.summary;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Fuel</h1>
          <p className="page-subtitle">
            Log each delivery with the price of that day. When the invoice comes, BusinessOS compares it with the delivery and shows any
            amount billed above the delivery-day price.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => setSheet({ kind: "invoice" })}>
            <FileText />
            Add an invoice
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setSheet({ kind: "delivery" })}>
            <Truck />
            Log a delivery
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="alert-banner error">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="alert-banner ok">
          {notice}
        </div>
      )}

      <div className="segmented" role="tablist">
        <button type="button" role="tab" className={tab === "differences" ? "active" : ""} onClick={() => setTab("differences")}>Gallons received</button>
        <button type="button" role="tab" className={tab === "loads" ? "active" : ""} onClick={() => setTab("loads")}>
          Deliveries and invoices
        </button>
        <button type="button" role="tab" className={tab === "prices" ? "active" : ""} onClick={() => setTab("prices")}>
          Day prices
        </button>
      </div>

      {tab === "differences" ? <FuelDifferences loads={board?.loads ?? []} loading={!board} token={token} onChanged={() => void load()} /> : tab === "prices" ? (
        <DayPricesPanel
          token={token}
          locations={locations}
          suppliers={suppliers}
          onChanged={() => void load()}
          onAdd={(preset) => setSheet({ kind: "price", preset })}
        />
      ) : (
        <>
          <div className="kpi-grid">
            <button
              type="button"
              className={`kpi-card ${s && s.possibleOverchargeCount > 0 ? "alert" : ""}`}
              onClick={() => setFilter("attention")}
            >
              <div className="kpi-label">Possible overcharges</div>
              <div className="kpi-value">{s ? money(s.possibleOverchargeAmount) : ""}</div>
              <div className="kpi-meta">
                {s ? `${s.possibleOverchargeCount} invoice line${s.possibleOverchargeCount === 1 ? "" : "s"} to look at` : ""}
              </div>
            </button>
            <button type="button" className="kpi-card" onClick={() => setFilter("waiting")}>
              <div className="kpi-label">Waiting for invoice</div>
              <div className="kpi-value">{s?.waitingForInvoice ?? ""}</div>
              <div className="kpi-meta">Deliveries with no invoice yet</div>
            </button>
            <button type="button" className={`kpi-card ${s && s.needsDayPrice > 0 ? "warn" : ""}`} onClick={() => setFilter("attention")}>
              <div className="kpi-label">Need a day price</div>
              <div className="kpi-value">{s?.needsDayPrice ?? ""}</div>
              <div className="kpi-meta">Add the price of the delivery day</div>
            </button>
            <button type="button" className="kpi-card ok" onClick={() => setFilter("done")}>
              <div className="kpi-label">Credit received</div>
              <div className="kpi-value">{s ? money(s.recoveredAmount) : ""}</div>
              <div className="kpi-meta">{s ? `${money(s.confirmedOverchargeAmount)} confirmed and open` : ""}</div>
            </button>
          </div>

          {s && (
            <section className="qb-widget" style={{ marginBottom: "1rem" }}>
              <div className="qb-widget-head">
                <span className="qb-widget-title">Fuel Deliveries &amp; Audit Pipeline</span>
                <span className="small muted">{s.loads} total loads in period</span>
              </div>
              <SegmentedMeterBar
                emptyLabel="Log a fuel delivery or upload a BOL to visualize loads"
                segments={[
                  {
                    key: "overcharges",
                    label: "Overcharge flags",
                    value: s.possibleOverchargeCount,
                    color: "#d52b1e",
                    onClick: () => setFilter("attention"),
                  },
                  {
                    key: "needs_price",
                    label: "Needs day price",
                    value: s.needsDayPrice,
                    color: "#e97700",
                    onClick: () => setFilter("attention"),
                  },
                  {
                    key: "waiting",
                    label: "Waiting for invoice",
                    value: s.waitingForInvoice,
                    color: "#0077c5",
                    onClick: () => setFilter("waiting"),
                  },
                  {
                    key: "matches",
                    label: "Matched clean",
                    value: s.matches,
                    color: "#2ca01c",
                    onClick: () => setFilter("done"),
                  },
                ]}
              />
            </section>
          )}

          <div className="card flush">
            <div className="card-header" style={{ flexWrap: "wrap" }}>
              <div className="segmented" style={{ margin: 0 }}>
                {(
                  [
                    ["all", "All"],
                    ["attention", "Needs a look"],
                    ["waiting", "Waiting for invoice"],
                    ["done", "Done"],
                  ] as Array<[Filter, string]>
                ).map(([key, label]) => (
                  <button key={key} type="button" className={filter === key ? "active" : ""} onClick={() => setFilter(key)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="row">
                <label className="row" style={{ flexDirection: "row", alignItems: "center" }}>
                  <span>From</span>
                  <input type="date" value={from || board?.from || ""} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="row" style={{ flexDirection: "row", alignItems: "center" }}>
                  <span>To</span>
                  <input type="date" value={to || board?.to || ""} onChange={(e) => setTo(e.target.value)} />
                </label>
              </div>
            </div>

            {!board ? (
              <TableSkeleton columns={8} rows={6} />
            ) : rows.length === 0 ? (
              <Empty title={board.loads.length === 0 ? "No deliveries in these dates" : "Nothing in this list"}>
                {board.loads.length === 0 && <span>Log a delivery when the truck comes, or add an invoice.</span>}
              </Empty>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 28 }} />
                      <th>Delivered</th>
                      <th>Store</th>
                      <th>Vendor</th>
                      <th>Fuel</th>
                      <th>Invoice</th>
                      <th>Status</th>
                      <th className="num">Over the day price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((l) => {
                      const open = expanded.has(l.key);
                      const age = daysAgo(l.deliveryDate);
                      const over = l.lines.reduce((sum, x) => {
                        if (!x.check) return sum;
                        if (x.state === "possible_overcharge") return sum + Number(x.check.difference);
                        if (["overcharge_confirmed", "disputed", "credit_requested"].includes(x.state)) {
                          const confirmed = Number(x.check.confirmedOvercharge);
                          return sum + (confirmed > 0 ? confirmed : Number(x.check.difference));
                        }
                        return sum;
                      }, 0);
                      return (
                        <Fragment key={l.key}>
                          <tr id={`load-${l.key}`} className={`clickable ${open ? "selected" : ""}`} onClick={() => toggle(l.key)}>
                            <td>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</td>
                            <td>
                              {l.deliveryDate ? (
                                <>
                                  <div style={{ fontWeight: 550 }}>{shortDate(l.deliveryDate)}</div>
                                  <div className="small muted">{l.ticket ? `Ticket ${l.ticket}` : ""}</div>
                                </>
                              ) : (
                                <span className="muted">No delivery logged</span>
                              )}
                            </td>
                            <td>
                              <div className="store-tag">{l.location.code}</div>
                              <div className="small muted">{l.location.name}</div>
                            </td>
                            <td>{l.supplier?.name ?? <span className="muted">Not given</span>}</td>
                            <td>
                              {l.lines.map((x, i) => (
                                <span key={`${x.grade}-${i}`} className="grade-chip">
                                  {gradeName(x.grade)} {count0(x.deliveredGallons ?? x.invoice?.gallons)} gal
                                </span>
                              ))}
                            </td>
                            <td>
                              {l.invoiceNumbers.length > 0 ? (
                                l.invoiceNumbers.join(", ")
                              ) : (
                                <span className="muted">
                                  Not yet{age !== null && age > 0 ? ` (${age} day${age === 1 ? "" : "s"})` : ""}
                                </span>
                              )}
                            </td>
                            <td>
                              <Badge tone={STATE[l.state].tone}>{STATE[l.state].label}</Badge>
                            </td>
                            <td className="num" style={{ fontWeight: 600, color: over > 0 ? "var(--danger-text)" : undefined }}>
                              {over > 0 ? money(over) : ""}
                            </td>
                          </tr>
                          {open && (
                            <tr className="detail-row">
                              <td colSpan={8}>
                                <div className="check-detail">
                                  {l.ticketDocumentId && (
                                    <div className="row">
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        onClick={() =>
                                          setSheet({
                                            kind: "ticket",
                                            documentId: l.ticketDocumentId!,
                                            title: l.ticket ? `Ticket ${l.ticket}` : "Delivery ticket",
                                          })
                                        }
                                      >
                                        <Image />
                                        Ticket photo
                                      </button>
                                      <span className="small muted">Saved by the store with this delivery.</span>
                                    </div>
                                  )}
                                  {l.lines.map((x, i) => (
                                    <LineDetail
                                      key={`${x.grade}-${i}`}
                                      load={l}
                                      line={x}
                                      busy={busy}
                                      waitingLines={waitingLines.filter((w) => w.line.grade === x.grade && w.load.location.id === l.location.id)}
                                      onReview={review}
                                      onRecheck={recheck}
                                      onLink={link}
                                      onAddPrice={(preset) => setSheet({ kind: "price", preset })}
                                      onAddInvoice={(preset) => setSheet({ kind: "invoice", preset })}
                                    />
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {sheet?.kind === "delivery" && (
        <DeliverySheet
          token={token}
          locations={locations}
          suppliers={suppliers}
          defaultLocationId={selectedLocationId}
          onClose={() => setSheet(null)}
          onSaved={(msg) => {
            setSheet(null);
            setNotice(msg);
            void load();
          }}
        />
      )}
      {sheet?.kind === "invoice" && (
        <InvoiceSheet
          token={token}
          locations={locations}
          suppliers={suppliers}
          preset={sheet.preset}
          defaultLocationId={selectedLocationId}
          onClose={() => setSheet(null)}
          onSaved={(msg) => {
            setSheet(null);
            setNotice(msg);
            void load();
          }}
        />
      )}
      {sheet?.kind === "ticket" && (
        <Sheet title={sheet.title} subtitle="The photo or file the store saved with this delivery." onClose={() => setSheet(null)}>
          <SourcePreviewPanel token={token} documentId={sheet.documentId} />
        </Sheet>
      )}
      {sheet?.kind === "price" && (
        <Sheet title="Add a day price" subtitle="The price per gallon on one day, with the place you read it." onClose={() => setSheet(null)}>
          <DayPriceForm
            token={token}
            locations={locations}
            suppliers={suppliers}
            preset={sheet.preset}
            onSaved={(msg) => {
              setSheet(null);
              setNotice(msg);
              void load();
            }}
          />
        </Sheet>
      )}
    </div>
  );
}

function gradeName(grade: string): string {
  return grade ? grade.charAt(0).toUpperCase() + grade.slice(1) : "Fuel";
}

function count0(value: string | null | undefined): string {
  const n = Number(value ?? 0);
  return (Number.isFinite(n) ? n : 0).toLocaleString("en-US", { maximumFractionDigits: 1 });
}

function LineDetail({
  load,
  line,
  busy,
  waitingLines,
  onReview,
  onRecheck,
  onLink,
  onAddPrice,
  onAddInvoice,
}: {
  load: Load;
  line: BoardLine;
  busy: string;
  waitingLines: Array<{ load: Load; line: BoardLine }>;
  onReview: (checkId: string, action: string, extra: Record<string, string>, message: string) => Promise<void>;
  onRecheck: (invoiceId: string) => Promise<void>;
  onLink: (invoiceId: string, lineId: string, deliveryId: string) => Promise<void>;
  onAddPrice: (preset: PricePreset) => void;
  onAddInvoice: (preset: InvoicePreset) => void;
}) {
  const [credit, setCredit] = useState("");
  const [linkTo, setLinkTo] = useState("");
  const c = line.check;
  const st = STATE[line.state];
  const isAlert = st.tone === "alert";
  const perGallon = c ? Number(c.pricePerGallonDifference) : 0;
  const total = c ? Number(c.difference) : 0;
  const owed = c ? (Number(c.confirmedOvercharge) > 0 ? c.confirmedOvercharge : c.difference) : "0";

  return (
    <div className={`check-line ${isAlert ? "alert" : ""}`}>
      <div className="row between">
        <div className="row">
          <strong>{gradeName(line.grade)}</strong>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        {line.invoice && (
          <span className="small muted">
            Invoice {line.invoice.number}, dated {shortDate(line.invoice.date)}
          </span>
        )}
      </div>

      <div className="check-figures">
        <Figure label="Delivered" value={line.deliveredGallons ? gallons(line.deliveredGallons) : "Not logged"} />
        <Figure
          label="Delivery-day price"
          value={line.dayPrice ? `${pricePerGallon(line.dayPrice)} / gal` : "Not entered"}
          sub={
            line.dayPriceSource?.kind === "entered_with_delivery"
              ? "Entered with the delivery"
              : line.dayPriceSource?.name
                ? `From ${line.dayPriceSource.name}`
                : undefined
          }
          href={line.dayPriceSource?.url ?? undefined}
        />
        <Figure label="Invoiced" value={line.invoice ? gallons(line.invoice.gallons) : "No invoice yet"} />
        <Figure label="Invoice price" value={line.invoice ? `${pricePerGallon(line.invoice.unitPrice)} / gal` : ""} />
        {c && line.invoice && line.dayPrice && (
          <>
            <Figure label="Difference a gallon" value={pricePerGallon(perGallon)} alert={perGallon > 0} />
            <Figure label="Total difference" value={money(total)} alert={total > 0} />
          </>
        )}
      </div>

      {c?.explanation && <p className="explanation">{c.explanation}</p>}
      {line.state === "waiting_for_invoice" && (
        <p className="explanation">
          The invoice has not been entered yet. When it comes, add it here or upload it, and the check runs on its own.
        </p>
      )}

      <div className="row" style={{ marginTop: "0.75rem" }}>
        {c && line.state === "possible_overcharge" && (
          <>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={Boolean(busy)}
              onClick={() => void onReview(c.id, "verify", {}, "Marked as an overcharge. You can now dispute it with the vendor.")}
            >
              Confirm overcharge
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={Boolean(busy)}
              onClick={() => void onReview(c.id, "resolve", {}, "Marked as fine.")}
            >
              Price is fine
            </button>
          </>
        )}
        {c && line.state === "overcharge_confirmed" && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(busy)}
            onClick={() => void onReview(c.id, "dispute", { disputedAmount: fixedAmount(owed) }, "Marked as disputed with the vendor.")}
          >
            Disputed with vendor
          </button>
        )}
        {c && (line.state === "overcharge_confirmed" || line.state === "disputed") && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(busy)}
            onClick={() => void onReview(c.id, "credit_requested", {}, "Marked as credit requested.")}
          >
            Credit requested
          </button>
        )}
        {c && ["overcharge_confirmed", "disputed", "credit_requested"].includes(line.state) && (
          <div className="row">
            <input
              aria-label="Credit amount"
              placeholder={`Credit amount, e.g. ${Number(owed).toFixed(2)}`}
              value={credit}
              onChange={(e) => setCredit(e.target.value)}
              style={{ width: 200 }}
              inputMode="decimal"
            />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={Boolean(busy) || !validAmount(credit)}
              onClick={() =>
                void onReview(c.id, "credit_received", { recoveredCreditAmount: fixedAmount(credit) }, `Credit of ${money(credit)} saved.`)
              }
            >
              Credit received
            </button>
          </div>
        )}
        {line.state === "needs_day_price" && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() =>
              onAddPrice({
                date: load.deliveryDate ?? undefined,
                grade: line.grade,
                supplierName: load.supplier?.name,
                locationId: load.location.id,
              })
            }
          >
            <Tag />
            Add the day price
          </button>
        )}
        {line.state === "waiting_for_invoice" && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() =>
              onAddInvoice({
                locationId: load.location.id,
                supplierName: load.supplier?.name,
                ticket: load.ticket ?? undefined,
                deliveryDate: load.deliveryDate ?? undefined,
                lines: load.lines.filter((x) => x.state === "waiting_for_invoice").map((x) => ({ grade: x.grade, gallons: x.deliveredGallons ?? "" })),
              })
            }
          >
            <FileText />
            Add the invoice
          </button>
        )}
        {line.invoice && (line.state === "no_delivery" || line.state === "needs_review") && waitingLines.length > 0 && (
          <div className="row">
            <select aria-label="Delivery to link" value={linkTo} onChange={(e) => setLinkTo(e.target.value)} style={{ width: 280 }}>
              <option value="">Pick the delivery this is for</option>
              {waitingLines.map((w) => (
                <option key={w.line.deliveryId!} value={w.line.deliveryId!}>
                  {shortDate(w.load.deliveryDate)}, {w.load.ticket}, {count0(w.line.deliveredGallons)} gal
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!linkTo || Boolean(busy)}
              onClick={() => void onLink(line.invoice!.id, line.invoice!.lineId, linkTo)}
            >
              Link
            </button>
          </div>
        )}
        {line.invoice && ["needs_day_price", "no_delivery", "needs_review"].includes(line.state) && (
          <button type="button" className="btn btn-sm btn-ghost" disabled={Boolean(busy)} onClick={() => void onRecheck(line.invoice!.id)}>
            <RefreshCw />
            Check again
          </button>
        )}
        {line.state === "credit_received" && c && <span className="small muted">Credit received: {money(c.recovered)}</span>}
      </div>
    </div>
  );
}

function Figure({ label, value, sub, href, alert }: { label: string; value: string; sub?: string; href?: string; alert?: boolean }) {
  return (
    <div>
      <div className="figure-label">{label}</div>
      <div className={`figure-value ${alert ? "alert" : ""}`}>{value}</div>
      {sub && (
        <div className="small muted">
          {href ? (
            <a href={href} target="_blank" rel="noreferrer">
              {sub} <ExternalLink size={11} />
            </a>
          ) : (
            sub
          )}
        </div>
      )}
    </div>
  );
}

function validAmount(v: string): boolean {
  const t = v.replace(/[$,\s]/g, "");
  return /^\d+(?:\.\d{1,6})?$/.test(t) && Number(t) > 0;
}

function fixedAmount(v: string): string {
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n.toFixed(4) : "0";
}

function cleanNumber(v: string): string {
  return v.replace(/[$,\s]/g, "");
}

function SupplierInput({ value, onChange, suppliers, id }: { value: string; onChange: (v: string) => void; suppliers: Supplier[]; id: string }) {
  return (
    <>
      <input list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Type or pick the vendor" />
      <datalist id={id}>
        {suppliers.map((s) => (
          <option key={s.id} value={s.name} />
        ))}
      </datalist>
    </>
  );
}

function GradeInput({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  return (
    <>
      <input list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Regular" />
      <datalist id={id}>
        {GRADES.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
    </>
  );
}

interface ReadResult {
  documentId: string;
  summaryMessage: string;
  extracted: { fields?: Array<{ key: string; value: string }>; lineItems?: Array<{ fuelGrade?: string | null; quantity?: string | null; unitPrice?: string | null }> };
}

/** The form a store uses when the truck finishes. Managers open it from Fuel, employees from their own page. */
export function DeliveryForm({
  token,
  locations,
  suppliers,
  defaultLocationId,
  onSaved,
  onCancel,
}: {
  token: string;
  locations: LocationRow[];
  suppliers: Supplier[];
  defaultLocationId: string;
  onSaved: (message: string) => void;
  onCancel?: () => void;
}) {
  const today = todayLocal();
  const [locationId, setLocationId] = useState(defaultLocationId || (locations.length === 1 ? locations[0]!.id : ""));
  const [supplierName, setSupplierName] = useState("");
  const [date, setDate] = useState(today);
  const [ticket, setTicket] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState([{ grade: "Regular", gallons: "", dayPrice: "" }]);
  const [photo, setPhoto] = useState<{ documentId: string; name: string; message: string } | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);

  function setLine(i: number, patch: Partial<{ grade: string; gallons: string; dayPrice: string }>) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  /** Fills only the boxes that are still empty, so nothing a person typed is replaced. */
  function fillFrom(res: ReadResult) {
    const fields = res.extracted.fields ?? [];
    const get = (key: string) => fields.find((f) => f.key === key && f.value)?.value ?? "";
    if (!ticket.trim()) setTicket(get("bolReference"));
    if (!supplierName.trim()) setSupplierName(get("vendor"));
    const readDate = (get("deliveryDate") || get("loadDate") || get("documentDate")).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(readDate) && readDate <= today && date === today) setDate(readDate);
    const fuel = (res.extracted.lineItems ?? []).filter((l) => l.fuelGrade && l.quantity);
    if (fuel.length > 0 && lines.every((l) => !l.gallons.trim())) {
      setLines(fuel.map((l) => ({ grade: gradeName(String(l.fuelGrade)), gallons: String(l.quantity), dayPrice: l.unitPrice ? String(l.unitPrice) : "" })));
    }
  }

  async function attach(file: File | undefined) {
    if (!file) return;
    setError("");
    if (!locationId) {
      setError("Pick the store first, then add the photo.");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError("That photo is larger than 15 MB.");
      return;
    }
    setReading(true);
    try {
      const res = await apiRequest<ReadResult>("/intake/pdf-extract-save", {
        token,
        method: "POST",
        body: {
          fileName: (file.name || "ticket.jpg").slice(0, 160),
          mimeType: inferMimeType(file),
          contentBase64: await fileToBase64(file),
          targetHint: "fuel_delivery",
          locationId,
          attachOnly: true,
        },
      });
      setPhoto({ documentId: res.documentId, name: file.name || "photo", message: res.summaryMessage });
      fillFrom(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setReading(false);
    }
  }

  async function save() {
    setError("");
    if (!locationId) return setError("Pick the store.");
    if (!date) return setError("Pick the delivery date.");
    const filled = lines.filter((l) => l.grade.trim() || l.gallons.trim());
    if (filled.length === 0) return setError("Enter at least one fuel and its gallons.");
    for (const l of filled) {
      if (!l.grade.trim()) return setError("Every line needs a fuel grade.");
      if (!validAmount(l.gallons)) return setError(`${l.grade}: enter the gallons delivered.`);
      if (l.dayPrice.trim() && !validAmount(l.dayPrice)) return setError(`${l.grade}: the price per gallon is not a number.`);
    }
    setSaving(true);
    try {
      // A past date is sent as 17:00 UTC, which is the same calendar day in every US time zone.
      const deliveredAt = date === today ? new Date().toISOString() : `${date}T17:00:00.000Z`;
      const res = await apiRequest<{ ticket: string }>("/fuel/loads", {
        token,
        method: "POST",
        body: {
          locationId,
          supplierName: supplierName.trim() || null,
          ticket: ticket.trim() || null,
          deliveredAt,
          note: note.trim() || null,
          sourceDocumentId: photo?.documentId ?? null,
          lines: filled.map((l) => ({ grade: l.grade.trim(), gallons: cleanNumber(l.gallons), dayPrice: l.dayPrice.trim() ? cleanNumber(l.dayPrice) : null })),
        },
      });
      onSaved(`Delivery saved as ticket ${res.ticket}. It will be checked when the invoice comes.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack" style={{ gap: "1rem" }}>
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <div className="form-grid">
        <label>
          Store
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">Pick a store</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {storeLabel(l)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Delivery date
          <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>

      <div className="upload-zone" style={{ margin: 0 }}>
        <div className="upload-zone-info">
          <div className="upload-icon">
            <Camera />
          </div>
          <div>
            <div className="upload-title">Photo of the delivery ticket</div>
            <div className="upload-sub">Optional. Values read from it fill the empty boxes below. A PDF works too.</div>
          </div>
        </div>
        <div className="upload-zone-actions">
          <button type="button" className="btn" disabled={reading} onClick={() => cameraRef.current?.click()}>
            <Camera />
            Take a photo
          </button>
          <button type="button" className="btn" disabled={reading} onClick={() => fileRef.current?.click()}>
            <Upload />
            {reading ? "Reading..." : "Choose a file"}
          </button>
        </div>
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            void attach(f);
          }}
        />
        <input
          ref={fileRef}
          type="file"
          accept={UPLOAD_ACCEPT}
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            void attach(f);
          }}
        />
      </div>
      {photo && (
        <div role="status" className="alert-banner ok" style={{ margin: 0 }}>
          {photo.message}
        </div>
      )}

      <div className="form-grid top">
        <label>
          Vendor
          {suppliers.length > 0 ? (
            <SupplierInput id="delivery-vendors" value={supplierName} onChange={setSupplierName} suppliers={suppliers} />
          ) : (
            <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder="Name on the ticket" />
          )}
        </label>
        <label>
          Ticket or BOL number
          <input value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="Optional" />
          <span className="hint">Leave empty and BusinessOS makes one.</span>
        </label>
      </div>

      <div>
        <p className="section-label">Fuel delivered</p>
        <div className="line-editor">
          {lines.map((l, i) => (
            <div key={i} className="line-editor-row three">
              <label>
                Grade
                <GradeInput id={`grade-d-${i}`} value={l.grade} onChange={(v) => setLine(i, { grade: v })} />
              </label>
              <label>
                Gallons
                <input inputMode="decimal" value={l.gallons} onChange={(e) => setLine(i, { gallons: e.target.value })} placeholder="2000" />
              </label>
              <label>
                Price per gallon that day
                <input inputMode="decimal" value={l.dayPrice} onChange={(e) => setLine(i, { dayPrice: e.target.value })} placeholder="2.50" />
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove line"
                disabled={lines.length === 1}
                onClick={() => setLines((prev) => prev.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          style={{ marginTop: "0.5rem" }}
          onClick={() => setLines((prev) => [...prev, { grade: "", gallons: "", dayPrice: "" }])}
        >
          <Plus />
          Add another fuel
        </button>
        <p className="hint" style={{ marginTop: "0.5rem" }}>
          If you leave the price empty, the owner adds it later under Day prices. The check waits for it.
        </p>
      </div>

      <label>
        Note
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
      </label>

      <div className="row" style={{ justifyContent: "flex-end" }}>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={saving || reading} onClick={() => void save()}>
          {saving ? "Saving..." : "Save delivery"}
        </button>
      </div>
    </div>
  );
}

function DeliverySheet({
  token,
  locations,
  suppliers,
  defaultLocationId,
  onClose,
  onSaved,
}: {
  token: string;
  locations: LocationRow[];
  suppliers: Supplier[];
  defaultLocationId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  return (
    <Sheet title="Log a delivery" subtitle="Enter what the truck dropped and the price per gallon of that day." onClose={onClose}>
      <DeliveryForm
        token={token}
        locations={locations}
        suppliers={suppliers}
        defaultLocationId={defaultLocationId}
        onSaved={onSaved}
        onCancel={onClose}
      />
    </Sheet>
  );
}

/** What an employee sees: one form to log the delivery at their store. */
export function EmployeeFuelView({ token, locations, selectedLocationId }: { token: string; locations: LocationRow[]; selectedLocationId: string }) {
  const [done, setDone] = useState<string[]>([]);
  const [formKey, setFormKey] = useState(0);
  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Log a fuel delivery</h1>
          <p className="page-subtitle">
            When the truck finishes, enter what it delivered and the price of the day. Take a photo of the ticket if you have it.
          </p>
        </div>
      </div>
      {done.length > 0 && (
        <div role="status" className="alert-banner ok">
          <div>
            {done.map((m, i) => (
              <div key={i}>{m}</div>
            ))}
          </div>
        </div>
      )}
      <div className="card" style={{ maxWidth: 760 }}>
        <DeliveryForm
          key={formKey}
          token={token}
          locations={locations}
          suppliers={[]}
          defaultLocationId={selectedLocationId}
          onSaved={(msg) => {
            setDone((prev) => [msg, ...prev].slice(0, 5));
            setFormKey((k) => k + 1);
          }}
        />
      </div>
    </div>
  );
}

function InvoiceSheet({
  token,
  locations,
  suppliers,
  preset,
  defaultLocationId,
  onClose,
  onSaved,
}: {
  token: string;
  locations: LocationRow[];
  suppliers: Supplier[];
  preset?: InvoicePreset;
  defaultLocationId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [locationId, setLocationId] = useState(preset?.locationId ?? defaultLocationId ?? "");
  const [supplierName, setSupplierName] = useState(preset?.supplierName ?? "");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(todayLocal());
  const [deliveryDate, setDeliveryDate] = useState(preset?.deliveryDate ?? "");
  const [ticket, setTicket] = useState(preset?.ticket ?? "");
  const [lines, setLines] = useState(
    preset?.lines?.length
      ? preset.lines.map((l) => ({ grade: l.grade, gallons: l.gallons ? String(Number(l.gallons)) : "", unitPrice: "", amount: "" }))
      : [{ grade: "Regular", gallons: "", unitPrice: "", amount: "" }],
  );
  const [taxes, setTaxes] = useState("");
  const [freight, setFreight] = useState("");
  const [fees, setFees] = useState("");
  const [total, setTotal] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function setLine(i: number, patch: Partial<{ grade: string; gallons: string; unitPrice: string; amount: string }>) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  async function save() {
    setError("");
    if (!invoiceNumber.trim()) return setError("Enter the invoice number.");
    if (!invoiceDate) return setError("Pick the invoice date.");
    const filled = lines.filter((l) => l.grade.trim() || l.gallons.trim() || l.unitPrice.trim());
    if (filled.length === 0) return setError("Enter at least one fuel line.");
    for (const l of filled) {
      if (!l.grade.trim()) return setError("Every line needs a fuel grade.");
      if (!validAmount(l.gallons)) return setError(`${l.grade}: enter the gallons billed.`);
      if (!validAmount(l.unitPrice)) return setError(`${l.grade}: enter the price per gallon on the invoice.`);
    }
    for (const [label, v] of [["Taxes", taxes], ["Freight", freight], ["Fees", fees], ["Total", total]] as const) {
      if (v.trim() && !/^-?\d+(?:\.\d{1,6})?$/.test(cleanNumber(v))) return setError(`${label} is not a number.`);
    }
    setSaving(true);
    try {
      await apiRequest("/fuel/invoices/enter", {
        token,
        method: "POST",
        body: {
          locationId: locationId || null,
          supplierName: supplierName.trim() || null,
          invoiceNumber: invoiceNumber.trim(),
          invoiceDate,
          deliveryDate: deliveryDate || null,
          ticket: ticket.trim() || null,
          taxes: taxes.trim() ? cleanNumber(taxes) : null,
          freight: freight.trim() ? cleanNumber(freight) : null,
          fees: fees.trim() ? cleanNumber(fees) : null,
          total: total.trim() ? cleanNumber(total) : null,
          lines: filled.map((l) => ({
            grade: l.grade.trim(),
            gallons: cleanNumber(l.gallons),
            unitPrice: cleanNumber(l.unitPrice),
            amount: l.amount.trim() ? cleanNumber(l.amount) : null,
          })),
        },
      });
      onSaved(`Invoice ${invoiceNumber.trim()} saved and checked against the delivery.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title="Add an invoice"
      subtitle="Type what the vendor billed. BusinessOS finds the delivery and compares the prices."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Checking..." : "Save and check"}
          </button>
        </>
      }
    >
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}

      <PdfDropSave
        token={token}
        targetHint="fuel_invoice"
        locationId={locationId || undefined}
        title="Have the invoice file?"
        subtitle="Upload the PDF or a photo. BusinessOS reads it and puts it in Inbox for you to check."
        buttonLabel="Upload invoice"
      />

      <div className="form-grid">
        <label>
          Vendor
          <SupplierInput id="invoice-vendors" value={supplierName} onChange={setSupplierName} suppliers={suppliers} />
        </label>
        <label>
          Invoice number
          <input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
        </label>
        <label>
          Invoice date
          <input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </label>
        <label>
          Delivery date
          <input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
          <span className="hint">If the invoice shows it.</span>
        </label>
        <label>
          Ticket or BOL number
          <input value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="Optional" />
        </label>
        <label>
          Store
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">Find it from the delivery</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {storeLabel(l)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div>
        <p className="section-label">Fuel billed</p>
        <div className="line-editor">
          {lines.map((l, i) => (
            <div key={i} className="line-editor-row">
              <label>
                Grade
                <GradeInput id={`grade-i-${i}`} value={l.grade} onChange={(v) => setLine(i, { grade: v })} />
              </label>
              <label>
                Gallons
                <input inputMode="decimal" value={l.gallons} onChange={(e) => setLine(i, { gallons: e.target.value })} />
              </label>
              <label>
                Price per gallon
                <input inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} placeholder="3.00" />
              </label>
              <label>
                Line amount
                <input inputMode="decimal" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} placeholder="Optional" />
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove line"
                disabled={lines.length === 1}
                onClick={() => setLines((prev) => prev.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          style={{ marginTop: "0.5rem" }}
          onClick={() => setLines((prev) => [...prev, { grade: "", gallons: "", unitPrice: "", amount: "" }])}
        >
          <Plus />
          Add another fuel
        </button>
      </div>

      <details>
        <summary>Taxes, freight, fees and total</summary>
        <div className="form-grid" style={{ marginTop: "0.75rem" }}>
          <label>
            Taxes
            <input inputMode="decimal" value={taxes} onChange={(e) => setTaxes(e.target.value)} />
          </label>
          <label>
            Freight
            <input inputMode="decimal" value={freight} onChange={(e) => setFreight(e.target.value)} />
          </label>
          <label>
            Other fees
            <input inputMode="decimal" value={fees} onChange={(e) => setFees(e.target.value)} />
          </label>
          <label>
            Invoice total
            <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} />
          </label>
        </div>
        <p className="hint" style={{ marginTop: "0.5rem" }}>
          These are saved with the invoice. The check compares the fuel price and gallons only.
        </p>
      </details>
    </Sheet>
  );
}

function DayPriceForm({
  token,
  locations,
  suppliers,
  preset,
  onSaved,
}: {
  token: string;
  locations: LocationRow[];
  suppliers: Supplier[];
  preset?: PricePreset;
  onSaved: (message: string) => void;
}) {
  const [date, setDate] = useState(preset?.date ?? todayLocal());
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [supplierName, setSupplierName] = useState(preset?.supplierName ?? "");
  const [locationId, setLocationId] = useState(preset?.locationId ?? "");
  const [entries, setEntries] = useState(
    preset?.grade ? [{ grade: preset.grade, price: "" }] : [{ grade: "Regular", price: "" }, { grade: "Diesel", price: "" }],
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function setEntry(i: number, patch: Partial<{ grade: string; price: string }>) {
    setEntries((prev) => prev.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  }

  async function save() {
    setError("");
    const filled = entries.filter((e) => e.price.trim());
    if (!date) return setError("Pick the date.");
    if (filled.length === 0) return setError("Enter at least one price.");
    for (const e of filled) {
      if (!e.grade.trim()) return setError("Every price needs a fuel grade.");
      if (!validAmount(e.price)) return setError(`${e.grade}: the price is not a number.`);
    }
    if (sourceUrl.trim() && !/^https?:\/\//i.test(sourceUrl.trim())) return setError("The link must start with http:// or https://");
    setSaving(true);
    try {
      const res = await apiRequest<{ saved: number; recheckedInvoices: number }>("/fuel/day-prices", {
        token,
        method: "POST",
        body: {
          date,
          entries: filled.map((e) => ({ grade: e.grade.trim(), price: cleanNumber(e.price) })),
          supplierName: supplierName.trim() || null,
          locationId: locationId || null,
          sourceName: sourceName.trim() || null,
          sourceUrl: sourceUrl.trim() || null,
        },
      });
      onSaved(
        `Saved ${res.saved} price${res.saved === 1 ? "" : "s"} for ${shortDate(date)}.` +
          (res.recheckedInvoices > 0 ? ` Checked ${res.recheckedInvoices} invoice${res.recheckedInvoices === 1 ? "" : "s"} again.` : ""),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack">
      <PriceNoticePaste onRead={(d,e)=>{if(d)setDate(d);if(e.length)setEntries(e);}} />
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <div className="form-grid">
        <label>
          Date
          <input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Where the price came from
          <input value={sourceName} onChange={(e) => setSourceName(e.target.value)} placeholder="Website or price sheet name" />
        </label>
        <label>
          Link
          <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://" />
        </label>
        <label>
          Vendor
          <SupplierInput id="price-vendors" value={supplierName} onChange={setSupplierName} suppliers={suppliers} />
          <span className="hint">Leave empty to use it for every vendor.</span>
        </label>
        <label>
          Store
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">All stores</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {storeLabel(l)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="line-editor">
        {entries.map((e, i) => (
          <div key={i} className="line-editor-row two">
            <label>
              Grade
              <GradeInput id={`grade-p-${i}`} value={e.grade} onChange={(v) => setEntry(i, { grade: v })} />
            </label>
            <label>
              Price per gallon
              <input inputMode="decimal" value={e.price} onChange={(ev) => setEntry(i, { price: ev.target.value })} placeholder="2.50" />
            </label>
            <button
              type="button"
              className="icon-btn"
              aria-label="Remove price"
              disabled={entries.length === 1}
              onClick={() => setEntries((prev) => prev.filter((_, j) => j !== i))}
            >
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
      <div className="row between">
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEntries((prev) => [...prev, { grade: "", price: "" }])}>
          <Plus />
          Add another grade
        </button>
        <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving..." : "Save prices"}
        </button>
      </div>
    </div>
  );
}

function DayPricesPanel({
  token,
  locations,
  suppliers,
  onChanged,
  onAdd,
}: {
  token: string;
  locations: LocationRow[];
  suppliers: Supplier[];
  onChanged: () => void;
  onAdd: (preset?: PricePreset) => void;
}) {
  const [prices, setPrices] = useState<DayPrice[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ prices: DayPrice[] }>("/fuel/day-prices", { token });
      setPrices(res.prices);
      setError("");
    } catch (err) {
      setError(errorText(err));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function remove(id: string) {
    setError("");
    setNotice("");
    try {
      await apiRequest(`/fuel/day-prices/${id}`, { token, method: "DELETE" });
      setNotice("Price deleted.");
      await load();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="split">
      <div className="card">
        <h2 className="card-title">Add a day price</h2>
        <p className="card-sub" style={{ marginBottom: "0.85rem" }}>
          The price per gallon on a given day. A delivery with no price entered uses the price saved here for its day.
        </p>
        <DayPriceForm
          token={token}
          locations={locations}
          suppliers={suppliers}
          onSaved={(msg) => {
            setNotice(msg);
            void load();
            onChanged();
          }}
        />
      </div>

      <div className="card flush">
        <div className="card-header">
          <div>
            <h2 className="card-title">Saved prices</h2>
            <p className="card-sub">Last 45 days. A price for one vendor or store is used before a general one.</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => onAdd()}>
            <Plus />
            Add
          </button>
        </div>
        {error && (
          <div role="alert" className="alert-banner error" style={{ margin: "1rem" }}>
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="alert-banner ok" style={{ margin: "1rem" }}>
            {notice}
          </div>
        )}
        {!prices ? (
          <TableSkeleton columns={6} rows={5} />
        ) : prices.length === 0 ? (
          <Empty title="No day prices saved">
            <span>Enter the price of the day for each grade, with the place you read it.</span>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Fuel</th>
                  <th className="num">Price</th>
                  <th>Applies to</th>
                  <th>Source</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {prices.map((p) => (
                  <tr key={p.id}>
                    <td>{shortDate(p.date)}</td>
                    <td>{p.grade}</td>
                    <td className="num">{pricePerGallon(p.price)}</td>
                    <td className="small">
                      {p.supplier?.name ?? "All vendors"}
                      <span className="muted">, {p.location ? p.location.code : "all stores"}</span>
                    </td>
                    <td className="small">
                      {p.sourceUrl ? (
                        <a href={p.sourceUrl} target="_blank" rel="noreferrer">
                          {p.sourceName || "Link"} <ExternalLink size={11} />
                        </a>
                      ) : (
                        (p.sourceName ?? <span className="muted">Not given</span>)
                      )}
                    </td>
                    <td className="num">
                      {p.usedByCheck ? (
                        <Badge tone="info">Used in a check</Badge>
                      ) : (
                        <button type="button" className="btn btn-sm btn-ghost" aria-label="Delete price" onClick={() => void remove(p.id)}>
                          <Trash2 />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
