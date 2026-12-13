import { formatDecimalScaled, parseDecimalScaled } from "./decimal.js";
export interface ReceiptMeasurement {
  method: "tank" | "direct" | "supplier_only";
  basis: "gross" | "net" | "unknown";
  confirmed: boolean;
  before?: string | null;
  after?: string | null;
  sales?: string | null;
  measured?: string | null;
  bolGross?: string | null;
  bolNet?: string | null;
  source: string;
  notes?: string;
}
export function receiptComparison(m: ReceiptMeasurement | null, billed: string | null) {
  const parse = (s: string | null | undefined) => s == null || s === "" ? null : parseDecimalScaled(s, 4);
  const before = parse(m?.before), after = parse(m?.after), sales = parse(m?.sales);
  const rise = before !== null && after !== null ? after - before : null;
  const received = !m?.confirmed || m.basis === "unknown" || m.method === "supplier_only" ? null
    : m.method === "direct" ? parse(m.measured)
    : rise !== null && sales !== null ? rise + sales : null;
  if (received !== null && received < 0n) throw new Error("Received gallons cannot be negative");
  const q = parse(billed), gap = q !== null && received !== null ? q - received : null;
  const bol = m?.basis === "net" ? parse(m.bolNet) : m?.basis === "gross" ? parse(m.bolGross) : null;
  const value = (v: bigint | null) => v === null ? null : formatDecimalScaled(v, 4);
  return { tankRise: value(rise), received: value(received), gap: value(gap),
    percent: gap !== null && q !== null && q > 0n ? Number(gap >= 0n ? (gap * 10000n + q / 2n) / q : -((-gap * 10000n + q / 2n) / q)) / 100 : null,
    bolGap: bol !== null && received !== null ? value(bol - received) : null,
    status: received === null ? "Evidence needed" : "Measurement confirmed" };
}
