import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

export function money(value: string | number | null | undefined, digits = 2): string {
  const n = Number(value ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  return `${safe < 0 ? "-" : ""}$${Math.abs(safe).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Fuel prices per gallon keep their third and fourth decimals when they have them. */
export function pricePerGallon(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  const digits = Math.max(2, Math.min(6, String(value).split(".")[1]?.replace(/0+$/, "").length ?? 0));
  return money(n, digits);
}

export function count(value: string | number | null | undefined, digits = 0): string {
  const n = Number(value ?? 0);
  return (Number.isFinite(n) ? n : 0).toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function gallons(value: string | number | null | undefined): string {
  return `${count(value, 1)} gal`;
}

/** yyyy-mm-dd shown as "Dec 9, 2026". Read as a calendar date, so the time zone does not move it. */
export function shortDate(value: string | null | undefined): string {
  if (!value) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function dateTime(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Today's calendar date on this device, yyyy-mm-dd. */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function daysAgo(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const then = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const t = todayLocal().split("-").map(Number);
  const now = Date.UTC(t[0]!, t[1]! - 1, t[2]!);
  return Math.round((now - then) / 86_400_000);
}

export type Tone = "alert" | "warn" | "ok" | "info" | "neutral";

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge dot ${tone === "neutral" ? "" : tone}`}>{children}</span>;
}

export function Sheet({
  title,
  subtitle,
  onClose,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-header">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="card-sub">{subtitle}</p>}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" aria-label="Close" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-footer">{footer}</div>}
      </aside>
    </>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

const SKELETON_WIDTHS = ["72%", "54%", "86%", "44%", "64%", "50%", "78%", "38%", "60%", "48%"];

export function TableSkeleton({
  columns = 5,
  rows = 6,
  compact = false,
}: {
  columns?: number;
  rows?: number;
  compact?: boolean;
}) {
  return (
    <div className="table-wrap" role="status" aria-busy="true" aria-label="Loading table">
      <table className={compact ? "ocr-table-compact" : undefined}>
        <thead>
          <tr>
            {Array.from({ length: columns }).map((_, cIdx) => (
              <th key={cIdx}>
                <span className="skeleton skeleton-head" style={{ width: cIdx === 0 ? "58%" : "68%" }} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, rIdx) => (
            <tr key={rIdx}>
              {Array.from({ length: columns }).map((_, cIdx) => {
                const width = SKELETON_WIDTHS[(rIdx * 3 + cIdx) % SKELETON_WIDTHS.length];
                const isBadgeCol = columns >= 4 && cIdx === columns - 2;
                return (
                  <td key={cIdx}>
                    <span
                      className={`skeleton${isBadgeCol ? " skeleton-pill" : ""}`}
                      style={{
                        width: isBadgeCol ? "74px" : width,
                        height: cIdx === 0 ? "13px" : undefined,
                      }}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="skeleton-list" role="status" aria-busy="true" aria-label="Loading list">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton-list-item">
          <span className="skeleton" style={{ width: SKELETON_WIDTHS[i % SKELETON_WIDTHS.length], height: "13px" }} />
          <span className="skeleton" style={{ width: "42%", height: "10px", opacity: 0.7 }} />
        </div>
      ))}
    </div>
  );
}

export function storeLabel(loc: { code: string; name: string }): string {
  return `${loc.code} \u00b7 ${loc.name}`;
}
