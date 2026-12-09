"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { api, ApiProblem, type BranchCode, type VehicleClass } from "@/api";
import { BRANCH_CODES, VEHICLE_CLASSES } from "@/api/types";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Field } from "@/components/you/Field";
import type { Notice } from "@/components/you/problem-text";
import { fleetNotice, serverFieldErrors } from "./fleet-problem";
import { branchLabel, CLASS_NAME } from "./labels";
import "@/components/desk/desk.css";
import "./fleet-ops.css";

const PLATE = /^[A-Z0-9-]{2,12}$/;
const FIELDS = ["plate", "vehicle_class", "branch", "odometer_km"] as const;

export function VehicleCreateScreen() {
  const router = useRouter();
  const [plate, setPlate] = useState("");
  const [vehicleClass, setVehicleClass] = useState<VehicleClass | "">("");
  const [branch, setBranch] = useState<BranchCode | "">("");
  const [odometer, setOdometer] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const plateRef = useRef<HTMLInputElement>(null);
  const classRef = useRef<HTMLSelectElement>(null);
  const branchRef = useRef<HTMLSelectElement>(null);
  const odometerRef = useRef<HTMLInputElement>(null);

  function focusFirst(found: Record<string, string>) {
    const order = [
      ["plate", plateRef],
      ["vehicle_class", classRef],
      ["branch", branchRef],
      ["odometer_km", odometerRef],
    ] as const;
    order.find(([key]) => found[key])?.[1].current?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (!PLATE.test(plate))
      found.plate = "Use 2 to 12 capitals, digits or hyphens.";
    if (!vehicleClass) found.vehicle_class = "Choose a class.";
    if (!branch) found.branch = "Choose a branch.";
    if (odometer !== "" && !/^\d+$/.test(odometer))
      found.odometer_km = "Enter whole kilometres, 0 or more.";
    setErrors(found);
    setNotice(null);
    if (Object.keys(found).length > 0) {
      focusFirst(found);
      return;
    }
    setBusy(true);
    try {
      const created = await api.createVehicle({
        plate,
        vehicle_class: vehicleClass as VehicleClass,
        branch: branch as BranchCode,
        ...(odometer !== "" && { odometer_km: Number(odometer) }),
      });
      router.push(`/fleet-ops/vehicles/${created.id}`);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiProblem && err.status === 409) {
        setNotice({
          title: "This plate is already in the fleet.",
          detail: err.problem.detail,
        });
        return;
      }
      const server = serverFieldErrors(err);
      const known: Record<string, string> = {};
      for (const key of FIELDS) if (server[key]) known[key] = server[key];
      setErrors(known);
      const base = fleetNotice(err, "change");
      const extra = Object.entries(server)
        .filter(([key]) => !(key in known))
        .map(([, msg]) => msg)
        .filter(Boolean);
      setNotice({
        ...base,
        detail: [base.detail, ...extra].filter(Boolean).join(" ") || undefined,
      });
      focusFirst(known);
    }
  }

  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <div>
          <p className="desk-back">
            <Link href="/fleet-ops/vehicles">← All vehicles</Link>
          </p>
          <h1>Add vehicle</h1>
        </div>
      </div>

      <form
        className="desk-form fo-form"
        noValidate
        onSubmit={(e) => void submit(e)}
      >
        <Field
          autoCapitalize="characters"
          autoComplete="off"
          error={errors.plate}
          hint="Capitals, digits and hyphens, 2 to 12 characters, e.g. YB-0061"
          inputRef={plateRef}
          label="Plate"
          maxLength={12}
          onChange={(e) => setPlate(e.target.value.toUpperCase())}
          value={plate}
        />

        <div className="desk-field">
          <label htmlFor="fo-new-class">Class</label>
          <select
            aria-describedby={
              errors.vehicle_class ? "fo-new-class-err" : undefined
            }
            aria-invalid={errors.vehicle_class ? true : undefined}
            id="fo-new-class"
            onChange={(e) =>
              setVehicleClass(e.target.value as VehicleClass | "")
            }
            ref={classRef}
            value={vehicleClass}
          >
            <option value="">Choose a class</option>
            {VEHICLE_CLASSES.map((code) => (
              <option key={code} value={code}>
                {CLASS_NAME[code]}
              </option>
            ))}
          </select>
          {errors.vehicle_class && (
            <span
              className="yu-field-error fo-field-error"
              id="fo-new-class-err"
            >
              {errors.vehicle_class}
            </span>
          )}
        </div>

        <div className="desk-field">
          <label htmlFor="fo-new-branch">Branch</label>
          <select
            aria-describedby={errors.branch ? "fo-new-branch-err" : undefined}
            aria-invalid={errors.branch ? true : undefined}
            id="fo-new-branch"
            onChange={(e) => setBranch(e.target.value as BranchCode | "")}
            ref={branchRef}
            value={branch}
          >
            <option value="">Choose a branch</option>
            {BRANCH_CODES.map((code) => (
              <option key={code} value={code}>
                {branchLabel(code)}
              </option>
            ))}
          </select>
          {errors.branch && (
            <span
              className="yu-field-error fo-field-error"
              id="fo-new-branch-err"
            >
              {errors.branch}
            </span>
          )}
        </div>

        <Field
          error={errors.odometer_km}
          hint="Leave empty for 0 km"
          inputMode="numeric"
          inputRef={odometerRef}
          label="Starting odometer"
          min={0}
          onChange={(e) => setOdometer(e.target.value)}
          step={1}
          type="number"
          value={odometer}
        />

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
            {busy ? "Adding…" : "Add vehicle"}
          </button>
          <Link className="desk-button is-secondary" href="/fleet-ops/vehicles">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
