"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { Vehicle } from "@/api";
import { FleetLoading, FleetProblem } from "./FleetStatus";
import {
  branchLabel,
  CLASS_NAME,
  formatKm,
  PMS_LABEL,
  STATUS_LABEL,
} from "./labels";
import { useFleetVehicles } from "./useFleetVehicles";

type Group = { key: string; title: string; rows: Vehicle[]; note?: string };

export function PmsBoardScreen() {
  const { state, reload } = useFleetVehicles({});

  // Grouped only by the server's pms_status. Kilometres are shown, never used to decide.
  const groups = useMemo<Group[]>(() => {
    if (state.kind !== "ready") return [];
    const live = state.items
      .filter((v) => v.status !== "RETIRED")
      .sort((a, b) => a.plate.localeCompare(b.plate));
    const out: Group[] = (["DUE", "WARNING", "OK"] as const).map((key) => ({
      key,
      title: PMS_LABEL[key],
      rows: live.filter((v) => v.pms_status === key),
      note: key === "DUE" ? "Blocked until a PMS is recorded." : undefined,
    }));
    const unknown = live.filter((v) => !v.pms_status);
    if (unknown.length > 0)
      out.push({ key: "NONE", title: "Not reported", rows: unknown });
    return out;
  }, [state]);

  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <div>
          <h1>PMS board</h1>
          <p>Most urgent first.</p>
          <p>Retired vehicles are not shown.</p>
        </div>
      </div>

      {state.kind === "loading" && <FleetLoading label="Loading PMS board…" />}
      {state.kind === "error" && (
        <FleetProblem notice={state.notice} onRetry={() => void reload()} />
      )}
      {state.kind === "ready" &&
        groups.map((group) => (
          <section
            aria-labelledby={`fo-pms-${group.key}`}
            className="desk-section"
            key={group.key}
          >
            <div className="desk-section-heading">
              <h2 id={`fo-pms-${group.key}`}>{group.title}</h2>
              <span className="desk-section-count">{group.rows.length}</span>
            </div>
            {group.note && group.rows.length > 0 && <p>{group.note}</p>}
            {group.rows.length === 0 ? (
              <p className="desk-empty">None.</p>
            ) : (
              <ul className="fo-pms-list">
                {group.rows.map((v) => (
                  <li key={v.id}>
                    <Link
                      className="desk-row-action"
                      href={`/fleet-ops/vehicles/${v.id}/maintenance`}
                    >
                      {v.plate}
                    </Link>
                    <span>
                      {CLASS_NAME[v.vehicle_class]}, {branchLabel(v.branch)}
                    </span>
                    <span>{STATUS_LABEL[v.status]}</span>
                    <span className="desk-numeric">
                      Since last PMS {formatKm(v.since_pms_km)}
                    </span>
                    <span className="desk-numeric">
                      Odometer {formatKm(v.odometer_km)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
    </div>
  );
}
