"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type BranchCode, type Vehicle } from "@/api";
import { BRANCH_CODES } from "@/api/types";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { ConfirmDialog } from "@/components/staff/ConfirmDialog";
import { Field } from "@/components/you/Field";
import type { Notice } from "@/components/you/problem-text";
import { FleetLoading, FleetProblem, NotInFleet } from "./FleetStatus";
import { fleetNotice, serverFieldErrors } from "./fleet-problem";
import {
  branchLabel,
  CLASS_NAME,
  formatKm,
  parseVehicleId,
  PMS_LABEL,
  STATUS_LABEL,
} from "./labels";
import { useFleetVehicles } from "./useFleetVehicles";
import "@/components/desk/desk.css";
import "./fleet-ops.css";

type Busy = "odometer" | "move" | "retire" | null;

function NoticeBox({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return (
    <ProblemNotice title={notice.title}>
      {notice.detail && <p>{notice.detail}</p>}
    </ProblemNotice>
  );
}

export function VehicleEditScreen({ vehicleId }: { vehicleId: string }) {
  const id = parseVehicleId(vehicleId);
  return id === null ? <NotInFleet /> : <VehicleEditLoaded id={id} />;
}

function VehicleEditLoaded({ id }: { id: number }) {
  const { state, reload } = useFleetVehicles({});
  // Every PATCH answer replaces the row: the screen shows the server's copy, never its own.
  const [answer, setAnswer] = useState<Vehicle | null>(null);
  const row =
    state.kind === "ready" ? state.items.find((v) => v.id === id) : undefined;
  const vehicle = answer ?? row;

  const [busy, setBusy] = useState<Busy>(null);
  const [odometer, setOdometer] = useState("");
  const [odometerError, setOdometerError] = useState<string>();
  const [odometerNotice, setOdometerNotice] = useState<Notice | null>(null);
  const [odometerLine, setOdometerLine] = useState("");
  const [moveTo, setMoveTo] = useState<BranchCode | "">("");
  const [moveError, setMoveError] = useState<string>();
  const [moveLine, setMoveLine] = useState("");
  const [retireLine, setRetireLine] = useState("");
  const [dialog, setDialog] = useState<"retire" | "move" | null>(null);
  const [dialogProblem, setDialogProblem] = useState<Notice | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusTitle = useRef(false);
  const odometerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusTitle.current) {
      focusTitle.current = false;
      titleRef.current?.focus();
    }
  });

  if (state.kind === "loading")
    return <FleetLoading label="Loading vehicle…" />;
  if (state.kind === "error")
    return (
      <div className="desk-page fo-page">
        <FleetProblem notice={state.notice} onRetry={() => void reload()} />
      </div>
    );
  if (!vehicle) return <NotInFleet />;

  const v = vehicle;
  const otherBranches = BRANCH_CODES.filter((code) => code !== v.branch);

  async function saveOdometer(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setOdometerLine("");
    setOdometerNotice(null);
    if (!/^\d+$/.test(odometer)) {
      setOdometerError("Enter whole kilometres, 0 or more.");
      odometerRef.current?.focus();
      return;
    }
    setOdometerError(undefined);
    setBusy("odometer");
    try {
      const saved = await api.updateVehicle(id, {
        odometer_km: Number(odometer),
      });
      setAnswer(saved);
      setOdometer("");
      setOdometerLine(
        `Saved. Odometer ${formatKm(saved.odometer_km)}, PMS ${
          saved.pms_status ? PMS_LABEL[saved.pms_status] : "not reported"
        }.`,
      );
    } catch (err) {
      setOdometerError(serverFieldErrors(err).odometer_km);
      setOdometerNotice(fleetNotice(err, "change"));
    } finally {
      setBusy(null);
    }
  }

  function askMove(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setMoveLine("");
    if (!moveTo) {
      setMoveError("Choose a branch.");
      return;
    }
    setMoveError(undefined);
    setDialogProblem(null);
    setDialog("move");
  }

  async function confirmMove() {
    if (!moveTo || busy) return;
    setBusy("move");
    setDialogProblem(null);
    try {
      const moved = await api.updateVehicle(id, { branch: moveTo });
      setAnswer(moved);
      setMoveTo("");
      setMoveLine(`Moved to ${branchLabel(moved.branch)}.`);
      setDialog(null);
    } catch (err) {
      setDialogProblem(fleetNotice(err, "change"));
    } finally {
      setBusy(null);
    }
  }

  async function confirmRetire() {
    if (busy) return;
    setBusy("retire");
    setDialogProblem(null);
    try {
      const retired = await api.updateVehicle(id, { status: "RETIRED" });
      setAnswer(retired);
      setRetireLine(`${retired.plate} is now ${STATUS_LABEL[retired.status]}.`);
      focusTitle.current = true;
      setDialog(null);
    } catch (err) {
      setDialogProblem(fleetNotice(err, "change"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <div>
          <p className="desk-back">
            <Link href="/fleet-ops/vehicles">← All vehicles</Link>
          </p>
          <h1 ref={titleRef} tabIndex={-1}>
            <span className="desk-plate">{v.plate}</span>{" "}
            {CLASS_NAME[v.vehicle_class]}
          </h1>
        </div>
      </div>

      <section aria-labelledby="fo-details" className="desk-section">
        <h2 id="fo-details">Details</h2>
        <dl className="desk-detail-list">
          <div>
            <dt>Branch</dt>
            <dd>{branchLabel(v.branch)}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{STATUS_LABEL[v.status]}</dd>
          </div>
          <div>
            <dt>Odometer</dt>
            <dd className="desk-numeric">{formatKm(v.odometer_km)}</dd>
          </div>
          <div>
            <dt>Since last PMS</dt>
            <dd className="desk-numeric">{formatKm(v.since_pms_km)}</dd>
          </div>
          <div>
            <dt>PMS status</dt>
            <dd>{v.pms_status ? PMS_LABEL[v.pms_status] : "Not reported"}</dd>
          </div>
          <div>
            <dt>Last PMS at</dt>
            <dd className="desk-numeric">{formatKm(v.odometer_at_last_pms)}</dd>
          </div>
        </dl>
        <p>
          <Link
            className="desk-row-action"
            href={`/fleet-ops/vehicles/${v.id}/maintenance`}
          >
            PMS history and record a service
          </Link>
        </p>
      </section>

      <section aria-labelledby="fo-odometer" className="desk-section">
        <h2 id="fo-odometer">Odometer</h2>
        <form
          className="desk-form"
          noValidate
          onSubmit={(e) => void saveOdometer(e)}
        >
          <Field
            error={odometerError}
            inputMode="numeric"
            inputRef={odometerRef}
            label="New odometer reading"
            min={0}
            onChange={(e) => setOdometer(e.target.value)}
            step={1}
            type="number"
            value={odometer}
          />
          <NoticeBox notice={odometerNotice} />
          <div className="desk-actions">
            <button
              className="desk-button is-secondary"
              disabled={busy !== null}
              type="submit"
            >
              {busy === "odometer" ? "Saving…" : "Save odometer"}
            </button>
          </div>
          <p className="desk-muted" role="status">
            {odometerLine}
          </p>
        </form>
      </section>

      <section aria-labelledby="fo-move" className="desk-section">
        <h2 id="fo-move">Move branch</h2>
        <form className="desk-form" noValidate onSubmit={askMove}>
          <div className="desk-field">
            <label htmlFor="fo-move-to">New branch</label>
            <select
              aria-describedby={moveError ? "fo-move-err" : undefined}
              aria-invalid={moveError ? true : undefined}
              id="fo-move-to"
              onChange={(e) => setMoveTo(e.target.value as BranchCode | "")}
              value={moveTo}
            >
              <option value="">Choose a branch</option>
              {otherBranches.map((code) => (
                <option key={code} value={code}>
                  {branchLabel(code)}
                </option>
              ))}
            </select>
            {moveError && (
              <span className="yu-field-error" id="fo-move-err">
                {moveError}
              </span>
            )}
          </div>
          <div className="desk-actions">
            <button
              className="desk-button is-secondary"
              disabled={busy !== null}
              type="submit"
            >
              Move vehicle
            </button>
          </div>
          <p className="desk-muted" role="status">
            {moveLine}
          </p>
        </form>
      </section>

      <section aria-labelledby="fo-retire" className="desk-section">
        <h2 id="fo-retire">Retire</h2>
        {v.status === "RETIRED" ? (
          <p>This vehicle is retired.</p>
        ) : (
          <div className="desk-actions">
            <button
              className="desk-button is-secondary"
              disabled={busy !== null}
              onClick={() => {
                setDialogProblem(null);
                setDialog("retire");
              }}
              type="button"
            >
              Retire vehicle
            </button>
          </div>
        )}
        <p className="desk-muted" role="status">
          {retireLine}
        </p>
      </section>

      {dialog === "retire" && (
        <ConfirmDialog
          body={
            <p>{v.plate} will be marked Retired. This screen has no undo.</p>
          }
          busy={busy === "retire"}
          busyLabel="Retiring…"
          cancelLabel="Keep vehicle"
          confirmLabel="Retire vehicle"
          destructive
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmRetire()}
          problem={<NoticeBox notice={dialogProblem} />}
          title={`Retire ${v.plate}?`}
        />
      )}
      {dialog === "move" && moveTo && (
        <ConfirmDialog
          body={
            <p>
              {v.plate} will move from {branchLabel(v.branch)} to{" "}
              {branchLabel(moveTo)}.
            </p>
          }
          busy={busy === "move"}
          busyLabel="Moving…"
          cancelLabel="Keep branch"
          confirmLabel="Confirm move"
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmMove()}
          problem={<NoticeBox notice={dialogProblem} />}
          title={`Move ${v.plate}?`}
        />
      )}
    </div>
  );
}
