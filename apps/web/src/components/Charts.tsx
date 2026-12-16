import { useState } from "react";

export interface ChartSegment {
  key: string;
  label: string;
  value: number;
  displayValue?: string;
  color: string;
  onClick?: () => void;
}

export function SegmentedMeterBar({
  segments,
  emptyLabel = "No items yet",
  height = 14,
}: {
  segments: ChartSegment[];
  emptyLabel?: string;
  height?: number;
}) {
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);

  return (
    <div className="qb-meter-wrap">
      <div className="qb-meter-track" style={{ height }} role="img" aria-label="Proportional status bar">
        {total <= 0 ? (
          <div className="qb-meter-empty" title={emptyLabel} />
        ) : (
          segments
            .filter((s) => s.value > 0)
            .map((seg) => {
              const pct = Math.max(2, (seg.value / total) * 100);
              const active = hoverKey === seg.key;
              return (
                <button
                  key={seg.key}
                  type="button"
                  className="qb-meter-seg"
                  style={{
                    width: `${pct}%`,
                    background: seg.color,
                    opacity: hoverKey && !active ? 0.45 : 1,
                    cursor: seg.onClick ? "pointer" : "default",
                  }}
                  title={`${seg.label}: ${seg.displayValue ?? seg.value}`}
                  onMouseEnter={() => setHoverKey(seg.key)}
                  onMouseLeave={() => setHoverKey(null)}
                  onClick={seg.onClick}
                />
              );
            })
        )}
      </div>

      <div className="qb-meter-legend">
        {segments.map((seg) => {
          const active = hoverKey === seg.key;
          return (
            <button
              key={seg.key}
              type="button"
              className={`qb-legend-item${active ? " active" : ""}`}
              onMouseEnter={() => setHoverKey(seg.key)}
              onMouseLeave={() => setHoverKey(null)}
              onClick={seg.onClick}
              style={{ cursor: seg.onClick ? "pointer" : "default" }}
            >
              <span className="qb-legend-dot" style={{ background: seg.color }} />
              <span className="qb-legend-label">{seg.label}</span>
              <strong className="qb-legend-val">{seg.displayValue ?? seg.value}</strong>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DonutBreakdownChart({
  segments,
  centerLabel,
  centerValue,
  size = 152,
}: {
  segments: ChartSegment[];
  centerLabel: string;
  centerValue: string;
  size?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const positive = segments.filter((s) => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);

  const strokeWidth = 20;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;

  let cumulativeOffset = 0;

  const hovered = hoverIdx !== null ? positive[hoverIdx] : null;

  return (
    <div className="qb-donut-layout">
      <div className="qb-donut-svg-wrap" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={centerLabel}>
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="var(--surface-sunken)"
            strokeWidth={strokeWidth}
          />
          {total > 0 &&
            positive.map((seg, idx) => {
              const fraction = seg.value / total;
              const dashLength = Math.max(0, fraction * circumference - (positive.length > 1 ? 2.5 : 0));
              const dashOffset = -cumulativeOffset;
              cumulativeOffset += fraction * circumference;
              const isHover = hoverIdx === idx;
              return (
                <circle
                  key={seg.key}
                  cx={center}
                  cy={center}
                  r={radius}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={isHover ? strokeWidth + 4 : strokeWidth}
                  strokeDasharray={`${dashLength} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="butt"
                  transform={`rotate(-90 ${center} ${center})`}
                  style={{
                    transition: "stroke-width 0.16s ease, opacity 0.16s ease",
                    opacity: hoverIdx !== null && !isHover ? 0.5 : 1,
                    cursor: seg.onClick ? "pointer" : "default",
                  }}
                  onMouseEnter={() => setHoverIdx(idx)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onClick={seg.onClick}
                />
              );
            })}
        </svg>
        <div className="qb-donut-center">
          <div className="qb-donut-center-val">{hovered ? (hovered.displayValue ?? hovered.value) : centerValue}</div>
          <div className="qb-donut-center-lbl">{hovered ? hovered.label : centerLabel}</div>
        </div>
      </div>

      <div className="qb-donut-legend">
        {segments.map((seg) => {
          const posIdx = positive.findIndex((p) => p.key === seg.key);
          const pct = total > 0 && seg.value > 0 ? Math.round((seg.value / total) * 100) : 0;
          return (
            <button
              key={seg.key}
              type="button"
              className={`qb-donut-legend-row${hoverIdx !== null && hoverIdx === posIdx ? " active" : ""}`}
              onMouseEnter={() => (posIdx >= 0 ? setHoverIdx(posIdx) : undefined)}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={seg.onClick}
              style={{ cursor: seg.onClick ? "pointer" : "default" }}
            >
              <span className="qb-legend-dot" style={{ background: seg.color }} />
              <span className="qb-donut-legend-name">{seg.label}</span>
              <span className="qb-donut-legend-val">
                {seg.displayValue ?? seg.value}
                {total > 0 ? <span className="muted"> ({pct}%)</span> : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface StoreBarDatum {
  key: string;
  label: string;
  subLabel?: string;
  values: Array<{
    key: string;
    label: string;
    value: number;
    color: string;
  }>;
  onClick?: () => void;
}

export function GroupedBarChart({
  data,
  height = 200,
  emptyTitle = "No store comparison data yet",
}: {
  data: StoreBarDatum[];
  height?: number;
  emptyTitle?: string;
}) {
  const [hoverRow, setHoverRow] = useState<string | null>(null);

  if (data.length === 0) {
    return <div className="empty">{emptyTitle}</div>;
  }

  const maxValue = Math.max(
    4,
    ...data.flatMap((d) => d.values.map((v) => v.value)),
  );
  const series = data[0]?.values ?? [];

  return (
    <div className="qb-barchart-wrap">
      <div className="qb-barchart-grid" style={{ minHeight: height }}>
        {data.map((group) => {
          const isHovered = hoverRow === group.key;
          const rowSum = group.values.reduce((acc, v) => acc + v.value, 0);
          return (
            <div
              key={group.key}
              className={`qb-bar-group${isHovered ? " hovered" : ""}`}
              role={group.onClick ? "button" : undefined}
              tabIndex={group.onClick ? 0 : undefined}
              onMouseEnter={() => setHoverRow(group.key)}
              onMouseLeave={() => setHoverRow(null)}
              onClick={group.onClick}
              onKeyDown={(e) => {
                if (group.onClick && e.key === "Enter") group.onClick();
              }}
              style={{ cursor: group.onClick ? "pointer" : "default" }}
            >
              {isHovered && (
                <div className="qb-bar-tooltip">
                  <strong>{group.label}</strong>
                  {group.subLabel ? <span className="muted">{group.subLabel}</span> : null}
                  {group.values.map((v) => (
                    <div key={v.key} className="qb-bar-tooltip-line">
                      <span className="qb-legend-dot" style={{ background: v.color }} />
                      <span>{v.label}:</span>
                      <strong>{v.value}</strong>
                    </div>
                  ))}
                </div>
              )}

              <div className="qb-bar-columns" style={{ height: height - 42 }}>
                {group.values.map((bar) => {
                  const pct = Math.max(bar.value > 0 ? 10 : 4, Math.round((bar.value / maxValue) * 100));
                  return (
                    <div key={bar.key} className="qb-bar-col">
                      {bar.value > 0 && <span className="qb-bar-num">{bar.value}</span>}
                      <div
                        className="qb-bar-fill"
                        style={{
                          height: `${pct}%`,
                          background: bar.value > 0 ? bar.color : "var(--surface-sunken)",
                        }}
                      />
                    </div>
                  );
                })}
              </div>

              <div className="qb-bar-xlabel">
                <span className="qb-bar-code">{group.label}</span>
                {group.subLabel && <span className="qb-bar-sub">{group.subLabel}</span>}
                {rowSum === 0 && <span className="qb-bar-ok">All clear</span>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="qb-meter-legend" style={{ marginTop: "0.75rem" }}>
        {series.map((s) => (
          <div key={s.key} className="qb-legend-item">
            <span className="qb-legend-dot" style={{ background: s.color }} />
            <span className="qb-legend-label">{s.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
