"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiProblem, type Maintenance } from "@/api";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Field } from "@/components/you/Field";
import type { Notice } from "@/components/you/problem-text";
import { FleetLoading, FleetProblem, NotInFleet } from "./FleetStatus";
import { fleetNotice, serverFieldErrors } from "./fleet-problem";
import {
  CLASS_NAME,
  formatKm,
  parseVehicleId,
  PMS_LABEL,
  STATUS_LABEL,
} from "./labels";
import { useFleetVehicles } from "./useFleetVehicles";
import "@/components/desk/desk.css";
import "./fleet-ops.css";

type HistoryState =
  | { kind: "loading" }
  | { kind: "ready"; data: Maintenance }
  | { kind: "missing" }
  | { kind: "error"; notice: Notice };

const NOTES_MAX = 1000;

const dateFormat = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeZone: "Asia/Manila",
});

function dateLabel(value?: string): string {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.valueOf()) ? dateFormat.format(date) : "—";
}

export function MaintenanceScreen({ vehicleId }: { vehicleId: string }) {
  const id = parseVehicleId(vehicleId);
  return id === null ? <NotInFleet /> : <MaintenanceLoaded id={id} />;
}

function MaintenanceLoaded({ id }: { id: number }) {
  const vehicles = useFleetVehicles({});
  const [history, setHistory] = useState<HistoryState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [odometer, setOdometer] = useState("");
  const [notes, setNotes] = useState("");
  const [odometerError, setOdometerError] = useState<string>();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [recorded, setRecorded] = useState<{
    pms: Maintenance["pms_status"];
    fresh: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.maintenance(id).then(
      (data) => {
        if (live) setHistory({ kind: "ready", data });
      },
      (err: unknown) => {
        if (!live) return;
        setHistory(
          err instanceof ApiProblem && err.status === 404
            ? { kind: "missing" }
            : { kind: "error", notice: fleetNotice(err, "read") },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [id, attempt]);

  function retry() {
    setHistory({ kind: "loading" });
    setAttempt((n) => n + 1);
    void vehicles.reload();
  }

  const row =
    vehicles.state.kind === "ready"
      ? vehicles.state.items.find((v) => v.id === id)
      : undefined;

  if (history.kind === "missing") return <NotInFleet />;
  if (history.kind === "error")
    return (
      <div className="desk-page fo-page">
        <FleetProblem notice={history.notice} onRetry={retry} />
      </div>
    );
  if (vehicles.state.kind === "error")
    return (
      <div className="desk-page fo-page">
        <FleetProblem notice={vehicles.state.notice} onRetry={retry} />
      </div>
    );
  if (history.kind === "loading" || vehicles.state.kind === "loading")
    return <FleetLoading label="Loading PMS history…" />;
  if (!row) return <NotInFleet />;

  const data = history.data;
  const vehicle = row;

  async function record(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setRecorded(null);
    setNotice(null);
    if (odometer !== "" && !/^\d+$/.test(odometer)) {
      setOdometerError("Enter whole kilometres, 0 or more.");
      return;
    }
    setOdometerError(undefined);
    setBusy(true);
    const text = notes.trim();
    try {
      // No automatic retry: this POST has no Idempotency-Key, so a retry could record twice.
      const saved = await api.addMaintenance(id, {
        ...(odometer !== "" && { odometer_km: Number(odometer) }),
        ...(text !== "" && { notes: text }),
      });
      setHistory({ kind: "ready", data: saved });
      setOdometer("");
      setNotes("");
      // The vehicle's new status comes from the server's list, so wait for it.
      const fresh = await vehicles.refresh();
      setRecorded({ pms: saved.pms_status, fresh });
    } catch (err) {
      setOdometerError(serverFieldErrors(err).odometer_km);
      setNotice(fleetNotice(err, "change"));
    } finally {
      setBusy(false);
    }
  }

  const records = data.records ?? [];
  const line = !recorded
    ? ""
    : recorded.fresh
      ? `PMS recorded. PMS ${recorded.pms ? PMS_LABEL[recorded.pms] : "not reported"}, vehicle ${STATUS_LABEL[vehicle.status]}.`
      : "PMS recorded. Reload this page to see the vehicle's status.";

  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <div>
          <p className="desk-back">
            <Link href={`/fleet-ops/vehicles/${vehicle.id}`}>
              ← {vehicle.plate}
            </Link>
          </p>
          <h1>PMS history</h1>
          <p>
            {vehicle.plate}, {CLASS_NAME[vehicle.vehicle_class]}
          </p>
        </div>
      </div>

      <section aria-labelledby="fo-pms-facts" className="desk-section">
        <h2 id="fo-pms-facts">Where this car stands</h2>
        <dl className="desk-result-facts">
          <div>
            <dt>PMS status</dt>
            <dd className="fo-fact-word">
              {data.pms_status ? PMS_LABEL[data.pms_status] : "Not reported"}
            </dd>
          </div>
          <div>
            <dt>Since last PMS</dt>
            <dd>{formatKm(data.since_pms_km)}</dd>
          </div>
          <div>
            <dt>Odometer</dt>
            <dd>{formatKm(data.odometer_km)}</dd>
          </div>
          <div>
            <dt>Last PMS at</dt>
            <dd>{formatKm(data.odometer_at_last_pms)}</dd>
          </div>
          <div>
            <dt>Next PMS due at</dt>
            <dd>{formatKm(data.next_pms_due_at_km)}</dd>
          </div>
          <div>
            <dt>Vehicle status</dt>
            <dd className="fo-fact-word">{STATUS_LABEL[vehicle.status]}</dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="fo-pms-form" className="desk-section">
        <h2 id="fo-pms-form">Record a completed PMS</h2>
        <form className="desk-form" noValidate onSubmit={(e) => void record(e)}>
          <Field
            error={odometerError}
            hint={`Leave empty to use the current reading, ${formatKm(vehicle.odometer_km)}.`}
            inputMode="numeric"
            label="Odometer at service"
            min={0}
            onChange={(e) => setOdometer(e.target.value)}
            step={1}
            type="number"
            value={odometer}
          />
          <div className="desk-field">
            <label htmlFor="fo-pms-notes">Notes</label>
            <textarea
              id="fo-pms-notes"
              maxLength={NOTES_MAX}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              value={notes}
            />
            <span className="desk-muted">
              {notes.length}/{NOTES_MAX}
            </span>
          </div>
          {notice && (
            <ProblemNotice title={notice.title}>
              {notice.detail && <p>{notice.detail}</p>}
            </ProblemNotice>
          )}
          <div className="desk-actions">
            <button
              className="desk-button is-primary"
              disabled={busy}
              type="submit"
            >
              {busy ? "Recording…" : "Record PMS"}
            </button>
          </div>
        </form>
        <p className="desk-muted" role="status">
          {line}
        </p>
      </section>

      <section aria-labelledby="fo-pms-history" className="desk-section">
        <div className="desk-section-heading">
          <h2 id="fo-pms-history">Past services</h2>
          <span className="desk-section-count">{records.length}</span>
        </div>
        {records.length === 0 ? (
          <p className="desk-empty">No PMS recorded yet.</p>
        ) : (
          <div
            aria-label="Past services"
            className="desk-table-wrap"
            role="region"
            tabIndex={0}
          >
            <table className="desk-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Odometer</th>
                  <th scope="col">Notes</th>
                </tr>
              </thead>
              <tbody>
                {records.map((r, i) => (
                  <tr key={r.id ?? i}>
                    <td>{dateLabel(r.performed_at)}</td>
                    <td>{r.kind ?? "—"}</td>
                    <td className="desk-numeric">{formatKm(r.odometer_km)}</td>
                    <td>{r.notes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
