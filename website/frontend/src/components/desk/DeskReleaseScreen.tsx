"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Link from "next/link";
import {
  api,
  ApiProblem,
  newIdempotencyKey,
  type Invoice,
  type ReleaseRequest,
  type ReleaseResult,
  type Rental,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Field } from "@/components/you/Field";
import { commonNotice } from "@/components/you/problem-text";
import { sessionBranch } from "./session-branch";
import {
  checkRentalPhoto,
  RENTAL_PHOTO_ANGLES,
  RentalPhotoUploadError,
  type RentalPhotoAngle,
  type RentalPhotoFiles,
  uploadRentalPhoto,
} from "./rental-photo-upload";
import { RentalPhotoFields } from "./RentalPhotoFields";
import "./desk.css";

type ReleaseLoad =
  | { kind: "loading"; id: string }
  | {
      kind: "ready";
      id: string;
      rental: Rental;
      invoice: Invoice | null;
      vehicleOdometer: number | null;
    }
  | { kind: "missing"; id: string }
  | { kind: "error"; id: string; message: string };

type Fuel = "EMPTY" | "QUARTER" | "HALF" | "THREE_QUARTER" | "FULL";
const FUEL_LEVELS: readonly Fuel[] = [
  "EMPTY",
  "QUARTER",
  "HALF",
  "THREE_QUARTER",
  "FULL",
];

function ruleMessages(error: unknown): string[] {
  if (!(error instanceof ApiProblem) || error.status !== 422) return [];
  return (error.problem.errors ?? []).map((item) => {
    if (item.code === "LICENCE_NOT_VERIFIED")
      return "The customer’s licence must be verified before handoff.";
    if (item.code === "INVOICE_NOT_PAID")
      return "The reservation invoice must be paid before handoff.";
    if (item.code === "PICKUP_PHOTOS_MISSING") {
      const angles = Array.isArray(item.missing_angles)
        ? item.missing_angles.filter(
            (value): value is string => typeof value === "string",
          )
        : [];
      return angles.length
        ? `Add the missing pickup photos: ${angles.join(", ")}.`
        : "Add all four pickup photos.";
    }
    if (item.code === "PHOTO_INVALID")
      return "One of the photos could not be accepted. Choose it again.";
    if (item.code === "VEHICLE_NOT_RELEASABLE")
      return "This vehicle cannot be released yet. Check its maintenance status with your manager.";
    if (item.code === "ODOMETER_BELOW_RECORD") {
      const reading = item.recorded_odometer_km;
      return typeof reading === "number"
        ? `The odometer must be at least ${reading.toLocaleString("en-PH")} km.`
        : "The odometer is below the server’s recorded reading.";
    }
    return item.field && item.msg
      ? `${item.field}: ${item.msg}`
      : "Check the release details and try again.";
  });
}

function dateTime(value: string | undefined): string {
  if (!value) return "Time unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Manila",
  }).format(date);
}

export function DeskReleaseScreen({ rentalId }: { rentalId: string }) {
  const { status, user } = useSession();
  const [loaded, setLoaded] = useState<ReleaseLoad>({
    kind: "loading",
    id: rentalId,
  });
  const [attempt, setAttempt] = useState(0);
  const [odometer, setOdometer] = useState("");
  const [fuel, setFuel] = useState<Fuel>("FULL");
  const [files, setFiles] = useState<RentalPhotoFiles>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [result, setResult] = useState<ReleaseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const uploaded = useRef<
    Partial<Record<RentalPhotoAngle, { file: File; key: string }>>
  >({});
  const idempotency = useRef<{ body: string; key: string } | null>(null);
  const branch =
    user?.role === "branch_staff" ? sessionBranch(user.branch) : null;
  const canLoad = status === "authenticated" && Boolean(branch);

  const load = useCallback(async () => {
    if (!canLoad || !branch) return;
    setLoaded({ kind: "loading", id: rentalId });
    try {
      const rental = await api.rental(rentalId);
      const [invoice, vehicles] = await Promise.all([
        rental.invoice_id
          ? api.invoice(rental.invoice_id).catch(() => null)
          : Promise.resolve(null),
        api.vehicles({ branch }).catch(() => null),
      ]);
      const vehicleOdometer =
        vehicles?.items?.find((vehicle) => vehicle.id === rental.vehicle_id)
          ?.odometer_km ?? null;
      setLoaded({
        kind: "ready",
        id: rentalId,
        rental,
        invoice,
        vehicleOdometer,
      });
      if (vehicleOdometer !== null) setOdometer(String(vehicleOdometer));
    } catch (error) {
      if (
        error instanceof ApiProblem &&
        (error.status === 403 || error.status === 404)
      )
        setLoaded({ kind: "missing", id: rentalId });
      else
        setLoaded({
          kind: "error",
          id: rentalId,
          message: commonNotice(error)?.detail ?? "Try again in a moment.",
        });
    }
  }, [branch, canLoad, rentalId]);

  useEffect(() => {
    if (canLoad) void Promise.resolve().then(load);
  }, [attempt, canLoad, load]);

  const current =
    loaded.id === rentalId
      ? loaded
      : { kind: "loading" as const, id: rentalId };

  async function getKey(angle: RentalPhotoAngle, file: File): Promise<string> {
    const cached = uploaded.current[angle];
    if (cached?.file === file) return cached.key;
    const key = await uploadRentalPhoto(rentalId, file);
    uploaded.current[angle] = { file, key };
    return key;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || current.kind !== "ready") return;
    setServerErrors([]);
    setErrorText(null);
    const errors: Record<string, string> = {};
    const reading = Number(odometer);
    if (!odometer.trim() || !Number.isSafeInteger(reading) || reading < 0)
      errors.odometer = "Enter a whole-number odometer reading.";
    for (const angle of RENTAL_PHOTO_ANGLES) {
      const file = files[angle];
      if (!file)
        errors[`photo_${angle}`] = `Choose the ${angle.toLowerCase()} photo.`;
      else {
        const problem = checkRentalPhoto(file);
        if (problem) errors[`photo_${angle}`] = problem;
      }
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;
    setBusy(true);
    try {
      const photos = await Promise.all(
        RENTAL_PHOTO_ANGLES.map(async (angle) => ({
          angle,
          key: await getKey(angle, files[angle]!),
        })),
      );
      const request: ReleaseRequest = { odometer_km: reading, fuel, photos };
      const signature = JSON.stringify(request);
      if (idempotency.current?.body !== signature)
        idempotency.current = { body: signature, key: newIdempotencyKey() };
      setResult(
        await api.releaseRental(rentalId, request, idempotency.current.key),
      );
      uploaded.current = {};
      setFiles({});
    } catch (error) {
      const rules = ruleMessages(error);
      if (rules.length) setServerErrors(rules);
      else if (error instanceof RentalPhotoUploadError)
        setErrorText(
          "A photo could not be uploaded. Check the connection and retry.",
        );
      else if (error instanceof ApiProblem && error.status === 409)
        setErrorText(
          "This rental is not ready to release. Refresh the desk board.",
        );
      else if (
        error instanceof ApiProblem &&
        (error.status === 403 || error.status === 404)
      )
        setErrorText("This rental is unavailable to your branch.");
      else
        setErrorText(commonNotice(error)?.detail ?? "Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  if (status === "unknown" || current.kind === "loading")
    return (
      <div className="desk-skeleton" role="status" aria-busy="true">
        Loading release details…
      </div>
    );
  if (status === "authenticated" && user?.role !== "branch_staff")
    return (
      <ProblemNotice title="This desk is for branch staff.">
        <p>Sign in with a branch staff account to continue.</p>
      </ProblemNotice>
    );
  if (status === "authenticated" && user?.role === "branch_staff" && !branch)
    return (
      <ProblemNotice title="Your staff account has no assigned branch.">
        <p>Ask your manager to update your staff account.</p>
      </ProblemNotice>
    );
  if (current.kind === "missing")
    return (
      <ProblemNotice title="This rental is unavailable to your branch.">
        <p>Return to the desk board or ask a manager for help.</p>
      </ProblemNotice>
    );
  if (current.kind === "error")
    return (
      <ProblemNotice title="We couldn't load this rental.">
        <p>{current.message}</p>
        <button
          className="desk-button is-secondary"
          type="button"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Try again
        </button>
      </ProblemNotice>
    );
  if (result) return <ReleaseReceipt result={result} />;

  const rental = current.rental;
  const photosReady = RENTAL_PHOTO_ANGLES.every(
    (angle) => files[angle] && !checkRentalPhoto(files[angle]!),
  );
  return (
    <section className="desk-page" aria-labelledby="desk-release-title">
      <div className="desk-page-heading">
        <div>
          <p className="desk-back">
            <Link href="/desk">Today’s desk board</Link>
          </p>
          <h1 id="desk-release-title">Release vehicle</h1>
        </div>
        <span className="desk-plate">{rental.plate ?? "Rental"}</span>
      </div>
      <p className="desk-intro">
        Complete the pickup record. The server makes the final licence, payment,
        and vehicle checks before handoff.
      </p>
      {errorText && (
        <ProblemNotice title="We couldn't release this vehicle.">
          <p>{errorText}</p>
        </ProblemNotice>
      )}
      {serverErrors.length > 0 && (
        <ProblemNotice title="The server blocked this release.">
          <p>Resolve every item, then submit again.</p>
          <ul>
            {serverErrors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </ProblemNotice>
      )}
      <section className="desk-section" aria-labelledby="desk-release-checks">
        <h2 id="desk-release-checks">Release checks</h2>
        <ul className="desk-check-list">
          <li>
            <span>Licence</span>
            <span className="desk-check-state is-pending">
              Server checks on release
            </span>
          </li>
          <li>
            <span>Reservation invoice</span>
            <span
              className={`desk-check-state ${current.invoice?.status === "PAID" ? "is-ready" : "is-pending"}`}
            >
              {current.invoice?.status ?? "Status checked by server"}
            </span>
          </li>
          <li>
            <span>Pickup photos</span>
            <span
              className={`desk-check-state ${photosReady ? "is-ready" : "is-pending"}`}
            >
              {photosReady ? "4 selected" : "4 required"}
            </span>
          </li>
        </ul>
      </section>
      <form
        className="desk-form"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <section
          className="desk-section"
          aria-labelledby="desk-release-details"
        >
          <h2 id="desk-release-details">Pickup details</h2>
          <div className="desk-fields">
            <Field
              label="Odometer (km)"
              name="odometer_km"
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              required
              value={odometer}
              error={fieldErrors.odometer}
              hint={
                current.vehicleOdometer === null
                  ? "Enter the current dashboard reading."
                  : `Server vehicle reading: ${current.vehicleOdometer.toLocaleString("en-PH")} km.`
              }
              onChange={(event) => setOdometer(event.target.value)}
            />
            <div className="yu-field">
              <label htmlFor="release-fuel">Fuel level</label>
              <select
                id="release-fuel"
                name="fuel"
                value={fuel}
                onChange={(event) => setFuel(event.target.value as Fuel)}
              >
                {FUEL_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p>
            Pickup: {dateTime(rental.start)} · Return: {dateTime(rental.end)}
          </p>
        </section>
        <RentalPhotoFields
          heading="Pickup photos"
          files={files}
          errors={fieldErrors}
          onChange={(angle, file) =>
            setFiles((currentFiles) => ({ ...currentFiles, [angle]: file }))
          }
        />
        <div className="desk-actions">
          <button
            className="desk-button is-primary"
            type="submit"
            disabled={busy || !photosReady}
            aria-busy={busy || undefined}
          >
            {busy ? "Checking release…" : "Release vehicle"}
          </button>
          <Link className="desk-button is-secondary" href="/desk">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}

function ReleaseReceipt({ result }: { result: ReleaseResult }) {
  return (
    <section
      className="desk-page"
      aria-labelledby="desk-release-receipt"
      aria-live="polite"
    >
      <div className="desk-page-heading">
        <div>
          <h1 id="desk-release-receipt">Vehicle released</h1>
          <p>{dateTime(result.released_at)}</p>
        </div>
        <span className="desk-status is-done">{result.status}</span>
      </div>
      <dl className="desk-result-facts">
        <div>
          <dt>Odometer</dt>
          <dd>{result.odometer_km?.toLocaleString("en-PH")} km</dd>
        </div>
        <div>
          <dt>Photos saved</dt>
          <dd>{result.photos}</dd>
        </div>
      </dl>
      <Link className="desk-button is-primary" href="/desk">
        Back to Today
      </Link>
    </section>
  );
}
