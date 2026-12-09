"use client";

import { useId } from "react";
import { type Dashboard, type FleetStatus, type VehicleStatus } from "@/api";
import { VEHICLE_STATUSES } from "@/api/types";
import { CLASS_NAME } from "@/components/home/classes";
import { formatPct } from "./exec-format";

// Two SVG charts for the executive dashboard. Every printed number is a server value.
// The only arithmetic here is drawing geometry (bar lengths); it never reaches the screen.
// Colours are DESIGN.md tokens, set in exec.css (never colour alone: each mark has a
// pattern, a direct label and a row in the data table that follows the chart).

type Utilisation = Dashboard["utilisation"][number];
type FleetItem = FleetStatus["items"][number];

export const BAND_TEXT: Record<Utilisation["band"], string> = {
  BELOW_TARGET: "Below target",
  ON_TARGET: "Within target",
  ABOVE_TARGET: "Above target",
  NO_DATA: "No data",
};

export const STATUS_TEXT: Record<VehicleStatus, string> = {
  AVAILABLE: "Available",
  RESERVED: "Reserved",
  RENTED: "Rented",
  MAINTENANCE: "In maintenance",
  OVERDUE: "Overdue",
  RETIRED: "Retired",
};

export const groupLabel = (branch: string, cls: keyof typeof CLASS_NAME) =>
  `${branch} · ${CLASS_NAME[cls] ?? cls}`;

const LABEL_W = 150;
const PLOT_W = 300;
const ROW_H = 38;
const TOP = 34;

export function UtilisationChart({
  rows,
  target,
}: {
  rows: Utilisation[];
  target: [number, number];
}) {
  const uid = useId().replace(/:/g, "");
  const x = (pct: number) =>
    LABEL_W + (Math.min(Math.max(pct, 0), 100) / 100) * PLOT_W;
  const height = TOP + rows.length * ROW_H + 26;
  const [lo, hi] = target;
  return (
    <svg
      className="exec-svg"
      viewBox={`0 0 640 ${height}`}
      role="img"
      aria-label={`Bar chart of utilisation by branch and class against a target of ${formatPct(lo)} to ${formatPct(hi)}. The data table below has every value.`}
    >
      <defs>
        <pattern
          id={`${uid}-band`}
          width="8"
          height="8"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" y1="0" x2="0" y2="8" className="exec-band-line" />
        </pattern>
      </defs>
      <rect
        x={x(lo)}
        y={TOP - 6}
        width={x(hi) - x(lo)}
        height={rows.length * ROW_H + 6}
        fill={`url(#${uid}-band)`}
      />
      {[lo, hi].map((t) => (
        <line
          key={t}
          x1={x(t)}
          x2={x(t)}
          y1={TOP - 6}
          y2={TOP + rows.length * ROW_H}
          className="exec-band-edge"
        />
      ))}
      <text x={x(lo)} y={14} className="exec-text exec-text-target">
        {`Target ${formatPct(lo)} to ${formatPct(hi)}`}
      </text>
      {[0, 25, 50, 75, 100].map((t) => (
        <text
          key={t}
          x={x(t)}
          y={height - 6}
          textAnchor="middle"
          className="exec-text exec-text-muted"
        >
          {`${t}%`}
        </text>
      ))}
      <line
        x1={LABEL_W}
        x2={LABEL_W}
        y1={TOP - 6}
        y2={TOP + rows.length * ROW_H}
        className="exec-axis"
      />
      {rows.map((r, i) => {
        const y = TOP + i * ROW_H;
        const pct = r.utilisation_pct;
        return (
          <g key={`${r.branch}-${r.vehicle_class}`} className="exec-row">
            <text
              x={LABEL_W - 8}
              y={y + 19}
              textAnchor="end"
              className="exec-text"
            >
              {groupLabel(r.branch, r.vehicle_class)}
            </text>
            {pct !== null && (
              <rect
                x={LABEL_W}
                y={y + 6}
                width={Math.max(x(pct) - LABEL_W, 0)}
                height={20}
                rx={3}
                className="exec-bar"
              />
            )}
            <text
              x={LABEL_W + PLOT_W + 12}
              y={y + 20}
              className="exec-text exec-text-value"
            >
              {pct === null
                ? BAND_TEXT[r.band]
                : `${formatPct(pct)} · ${BAND_TEXT[r.band]}`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// ---- Fleet status: one segmented bar per branch and class ----

const FLEET_LABEL_W = 150;
const FLEET_PLOT_W = 440;

interface FleetRow {
  key: string;
  label: string;
  parts: FleetItem[];
}

function fleetRows(items: FleetItem[]): FleetRow[] {
  const rows = new Map<string, FleetRow>();
  for (const it of items) {
    const key = `${it.branch}|${it.vehicle_class}`;
    const row = rows.get(key) ?? {
      key,
      label: groupLabel(it.branch, it.vehicle_class),
      parts: [],
    };
    row.parts.push(it);
    rows.set(key, row);
  }
  for (const row of rows.values())
    row.parts.sort(
      (a, b) =>
        VEHICLE_STATUSES.indexOf(a.status) - VEHICLE_STATUSES.indexOf(b.status),
    );
  return [...rows.values()];
}

export function StatusSwatch({ status }: { status: VehicleStatus }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg className="exec-swatch" viewBox="0 0 20 14" aria-hidden="true">
      <defs>
        <StatusPattern id={`${uid}-p`} status={status} />
      </defs>
      <rect
        width="20"
        height="14"
        rx="2"
        className={`exec-seg exec-seg-${status}`}
      />
      <rect
        width="20"
        height="14"
        rx="2"
        fill={`url(#${uid}-p)`}
        className="exec-seg-edge"
      />
    </svg>
  );
}

function StatusPattern({ id, status }: { id: string; status: VehicleStatus }) {
  switch (status) {
    case "RESERVED":
      return (
        <pattern
          id={id}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="6"
            className={`exec-pat-line exec-pat-${status}`}
          />
        </pattern>
      );
    case "MAINTENANCE":
      return (
        <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1" className="exec-pat-dot" />
        </pattern>
      );
    case "RETIRED":
      return (
        <pattern id={id} width="6" height="5" patternUnits="userSpaceOnUse">
          <line
            x1="0"
            y1="2.5"
            x2="6"
            y2="2.5"
            className={`exec-pat-line exec-pat-${status}`}
          />
        </pattern>
      );
    default:
      return (
        <pattern id={id} width="1" height="1" patternUnits="userSpaceOnUse" />
      );
  }
}

export function FleetChart({ items }: { items: FleetItem[] }) {
  const uid = useId().replace(/:/g, "");
  const rows = fleetRows(items);
  const height = rows.length * ROW_H + 8;
  return (
    <svg
      className="exec-svg"
      viewBox={`0 0 640 ${height}`}
      role="img"
      aria-label="Segmented bars of vehicle status for each branch and class. The data table below has every count."
    >
      <defs>
        {VEHICLE_STATUSES.map((s) => (
          <StatusPattern key={s} id={`${uid}-${s}`} status={s} />
        ))}
      </defs>
      {rows.map((row, i) => {
        const y = 4 + i * ROW_H;
        // Geometry only: segment width = count / row total.
        const total = row.parts.reduce((sum, p) => sum + p.count, 0);
        let cursor = FLEET_LABEL_W;
        return (
          <g key={row.key} className="exec-row">
            <text
              x={FLEET_LABEL_W - 8}
              y={y + 20}
              textAnchor="end"
              className="exec-text"
            >
              {row.label}
            </text>
            {row.parts.map((p) => {
              if (p.count <= 0 || total <= 0) return null;
              const w = (p.count / total) * FLEET_PLOT_W;
              const x0 = cursor;
              cursor += w;
              return (
                <g key={p.status}>
                  <rect
                    x={x0}
                    y={y + 4}
                    width={Math.max(w - 2, 1)}
                    height={24}
                    className={`exec-seg exec-seg-${p.status}`}
                  />
                  <rect
                    x={x0}
                    y={y + 4}
                    width={Math.max(w - 2, 1)}
                    height={24}
                    fill={`url(#${uid}-${p.status})`}
                    className="exec-seg-edge"
                  />
                  {w >= 22 && (
                    <text
                      x={x0 + (w - 2) / 2}
                      y={y + 21}
                      textAnchor="middle"
                      className={`exec-text exec-seg-num exec-seg-num-${p.status}`}
                    >
                      {p.count}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}
