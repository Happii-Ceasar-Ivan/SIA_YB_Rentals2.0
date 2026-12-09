"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { BranchCode, Vehicle, VehicleClass, VehicleStatus } from "@/api";
import { BRANCH_CODES, VEHICLE_CLASSES, VEHICLE_STATUSES } from "@/api/types";
import { FleetLoading, FleetProblem } from "./FleetStatus";
import {
  branchLabel,
  CLASS_NAME,
  formatKm,
  PMS_LABEL,
  STATUS_LABEL,
} from "./labels";
import { useFleetVehicles } from "./useFleetVehicles";

const normalise = (text: string) => text.toUpperCase().replace(/[\s-]/g, "");

function PmsCell({ vehicle }: { vehicle: Vehicle }) {
  if (!vehicle.pms_status)
    return <span className="desk-pms">Not reported</span>;
  return (
    <span className={`desk-pms is-${vehicle.pms_status.toLowerCase()}`}>
      {PMS_LABEL[vehicle.pms_status]}
      <small>{formatKm(vehicle.since_pms_km)} since PMS</small>
    </span>
  );
}

export function VehiclesScreen() {
  const [branch, setBranch] = useState<BranchCode | "">("");
  const [vehicleClass, setVehicleClass] = useState<VehicleClass | "">("");
  const [status, setStatus] = useState<VehicleStatus | "">("");
  const [plate, setPlate] = useState("");
  const { state, reload } = useFleetVehicles({
    branch: branch || undefined,
    vehicle_class: vehicleClass || undefined,
    status: status || undefined,
  });

  const rows = useMemo(() => {
    if (state.kind !== "ready") return [];
    const wanted = normalise(plate);
    return state.items
      .filter((v) => normalise(v.plate).includes(wanted))
      .sort((a, b) => a.plate.localeCompare(b.plate));
  }, [plate, state]);

  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <div>
          <h1>Vehicles</h1>
          <p>Every car in the fleet, as the server last reported it.</p>
        </div>
        <Link className="desk-button is-primary" href="/fleet-ops/vehicles/new">
          Add vehicle
        </Link>
      </div>

      <form
        aria-label="Filter vehicles"
        className="fo-filters"
        onSubmit={(event) => event.preventDefault()}
        role="search"
      >
        <div className="desk-field">
          <label htmlFor="fo-branch">Branch</label>
          <select
            id="fo-branch"
            onChange={(e) => setBranch(e.target.value as BranchCode | "")}
            value={branch}
          >
            <option value="">All branches</option>
            {BRANCH_CODES.map((code) => (
              <option key={code} value={code}>
                {branchLabel(code)}
              </option>
            ))}
          </select>
        </div>
        <div className="desk-field">
          <label htmlFor="fo-class">Class</label>
          <select
            id="fo-class"
            onChange={(e) =>
              setVehicleClass(e.target.value as VehicleClass | "")
            }
            value={vehicleClass}
          >
            <option value="">All classes</option>
            {VEHICLE_CLASSES.map((code) => (
              <option key={code} value={code}>
                {CLASS_NAME[code]}
              </option>
            ))}
          </select>
        </div>
        <div className="desk-field">
          <label htmlFor="fo-status">Status</label>
          <select
            id="fo-status"
            onChange={(e) => setStatus(e.target.value as VehicleStatus | "")}
            value={status}
          >
            <option value="">All statuses</option>
            {VEHICLE_STATUSES.map((code) => (
              <option key={code} value={code}>
                {STATUS_LABEL[code]}
              </option>
            ))}
          </select>
        </div>
        <div className="desk-field">
          <label htmlFor="fo-plate">Plate contains</label>
          <input
            autoComplete="off"
            id="fo-plate"
            onChange={(e) => setPlate(e.target.value)}
            type="search"
            value={plate}
          />
        </div>
      </form>

      {state.kind === "loading" && <FleetLoading label="Loading vehicles…" />}
      {state.kind === "error" && (
        <FleetProblem notice={state.notice} onRetry={() => void reload()} />
      )}
      {state.kind === "ready" && (
        <>
          <p className="desk-muted" role="status" aria-live="polite">
            {rows.length} of {state.items.length} vehicles shown
          </p>
          {state.items.length === 0 ? (
            <p className="desk-empty">No vehicles match these filters.</p>
          ) : rows.length === 0 ? (
            <div className="desk-actions">
              <p className="desk-empty">No plate contains “{plate.trim()}”.</p>
              <button
                className="desk-button is-secondary"
                onClick={() => setPlate("")}
                type="button"
              >
                Clear plate search
              </button>
            </div>
          ) : (
            <div
              aria-label="Vehicles"
              className="desk-table-wrap"
              role="region"
              tabIndex={0}
            >
              <table className="desk-table">
                <thead>
                  <tr>
                    <th scope="col">Plate</th>
                    <th scope="col">Class</th>
                    <th scope="col">Branch</th>
                    <th scope="col">Status</th>
                    <th scope="col">Odometer</th>
                    <th scope="col">PMS</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((v) => (
                    <tr key={v.id}>
                      <td>
                        <Link
                          className="desk-row-action"
                          href={`/fleet-ops/vehicles/${v.id}`}
                        >
                          {v.plate}
                        </Link>
                      </td>
                      <td>{CLASS_NAME[v.vehicle_class]}</td>
                      <td>{branchLabel(v.branch)}</td>
                      <td>
                        <span
                          className={`desk-status is-${v.status.toLowerCase()}`}
                        >
                          {STATUS_LABEL[v.status]}
                        </span>
                      </td>
                      <td className="desk-numeric">
                        {formatKm(v.odometer_km)}
                      </td>
                      <td>
                        <PmsCell vehicle={v} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
