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
  type Rental,
  type ReturnRequest,
  type ReturnResult,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import { formatPeso } from "@/components/site/format";
import { Field } from "@/components/you/Field";
import { commonNotice } from "@/components/you/problem-text";
import { sessionBranch } from "./session-branch";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import {
  checkRentalPhoto,
  RENTAL_PHOTO_ANGLES,
  RentalPhotoUploadError,
  type RentalPhotoFiles,
  uploadRentalPhoto,
} from "./rental-photo-upload";
import { RentalPhotoFields } from "./RentalPhotoFields";
import "./desk.css";

type RentalLoad =
  | { kind: "loading"; id: string }
  | { kind: "ready"; id: string; rental: Rental }
  | { kind: "missing"; id: string }
  | { kind: "error"; id: string; message: string };

const FUEL_LEVELS = [
  "EMPTY",
  "QUARTER",
  "HALF",
  "THREE_QUARTER",
  "FULL",
] as const;

function serverReturnErrors(error: unknown): string[] {
  if (!(error instanceof ApiProblem) || error.status !== 422) return [];
  return (error.problem.errors ?? []).map((item) => {
    if (item.code === "ODOMETER_BELOW_RELEASE") {
      const reading = item.release_odometer_km;
      return typeof reading === "number"
        ? `The odometer must be at least ${reading.toLocaleString("en-PH")} km.`
        : "The odometer reading is below the release reading.";
    }
    if (item.code === "RETURN_PHOTOS_MISSING") {
      const angles = Array.isArray(item.missing_angles)
        ? item.missing_angles.filter((x): x is string => typeof x === "string")
        : [];
      return angles.length
        ? `Add the missing return photos: ${angles.join(", ")}.`
        : "Add all four return photos.";
    }
    if (item.code === "PHOTO_INVALID")
      return "One of the photos could not be accepted. Choose it again.";
    if (item.field && item.msg) return `${item.field}: ${item.msg}`;
    return "Check the return details and try again.";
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

export function DeskReturnScreen({ rentalId }: { rentalId: string }) {
  const { status, user } = useSession();
  const [loaded, setLoaded] = useState<RentalLoad>({
    kind: "loading",
    id: rentalId,
  });
  const [attempt, setAttempt] = useState(0);
  const [odometer, setOdometer] = useState("");
  const [fuel, setFuel] = useState<(typeof FUEL_LEVELS)[number]>("FULL");
  const [files, setFiles] = useState<RentalPhotoFiles>({});
  const [damage, setDamage] = useState(false);
  const [severity, setSeverity] = useState<"MINOR" | "MODERATE" | "SEVERE">(
    "MINOR",
  );
  const [damageNotes, setDamageNotes] = useState("");
  const [damagePhoto, setDamagePhoto] = useState<File | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [result, setResult] = useState<ReturnResult | null>(null);
  const [busy, setBusy] = useState(false);
  const uploaded = useRef<Partial<Record<string, { file: File; key: string }>>>(
    {},
  );
  const idempotency = useRef<{ body: string; key: string } | null>(null);

  const branch =
    user?.role === "branch_staff" ? sessionBranch(user.branch) : null;
  const canLoad = status === "authenticated" && Boolean(branch);

  const load = useCallback(async () => {
    if (!canLoad) return;
    setLoaded({ kind: "loading", id: rentalId });
    try {
      const rental = await api.rental(rentalId);
      setLoaded({ kind: "ready", id: rentalId, rental });
      if (
        rental.release_odometer_km !== undefined &&
        rental.release_odometer_km !== null
      )
        setOdometer(String(rental.release_odometer_km));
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
  }, [canLoad, rentalId]);

  useEffect(() => {
    if (canLoad) void Promise.resolve().then(load);
  }, [attempt, canLoad, load]);

  const current =
    loaded.id === rentalId
      ? loaded
      : { kind: "loading" as const, id: rentalId };

  async function getKey(angle: string, file: File): Promise<string> {
    const cached = uploaded.current[angle];
    if (cached?.file === file) return cached.key;
    const key = await uploadRentalPhoto(rentalId, file);
    uploaded.current[angle] = { file, key };
    return key;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || current.kind !== "ready" || !branch) return;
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
    if (damage) {
      if (damageNotes.trim().length < 3)
        errors.damageNotes = "Describe the damage in at least 3 characters.";
      if (damagePhoto) {
        const problem = checkRentalPhoto(damagePhoto);
        if (problem) errors.damagePhoto = problem;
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
      const request: ReturnRequest = {
        odometer_km: reading,
        fuel,
        return_branch: branch,
        photos,
        ...(damage
          ? {
              damage: {
                severity,
                notes: damageNotes.trim(),
                ...(damagePhoto
                  ? {
                      photos: [
                        {
                          angle: "DETAIL" as const,
                          key: await getKey("DETAIL", damagePhoto),
                        },
                      ],
                    }
                  : {}),
              },
            }
          : {}),
      };
      const signature = JSON.stringify(request);
      if (idempotency.current?.body !== signature)
        idempotency.current = { body: signature, key: newIdempotencyKey() };
      setResult(
        await api.returnRental(rentalId, request, idempotency.current.key),
      );
      setFiles({});
      uploaded.current = {};
    } catch (error) {
      const rules = serverReturnErrors(error);
      if (rules.length) setServerErrors(rules);
      else if (error instanceof RentalPhotoUploadError)
        setErrorText(
          "A photo could not be uploaded. Check the connection and retry.",
        );
      else if (error instanceof ApiProblem && error.status === 403)
        setErrorText("This return must be recorded at your assigned branch.");
      else if (error instanceof ApiProblem && error.status === 404)
        setErrorText("This rental is unavailable to your branch.");
      else if (error instanceof ApiProblem && error.status === 409)
        setErrorText("This rental is no longer out. Refresh the desk board.");
      else
        setErrorText(commonNotice(error)?.detail ?? "Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  if (status === "unknown" || current.kind === "loading")
    return (
      <div className="desk-skeleton" role="status" aria-busy="true">
        Loading return…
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
          onClick={() => setAttempt((x) => x + 1)}
        >
          Try again
        </button>
      </ProblemNotice>
    );

  if (result) return <ReturnReceipt result={result} />;
  const rental = current.rental;

  return (
    <section className="desk-page" aria-labelledby="desk-return-title">
      <div className="desk-page-heading">
        <div>
          <p className="desk-back">
            <Link href="/desk">Today’s desk board</Link>
          </p>
          <h1 id="desk-return-title">Record a return</h1>
        </div>
        <span className="desk-plate">{rental.plate ?? "Rental"}</span>
      </div>
      <p className="desk-intro">
        Record the car’s condition and return details. The server calculates any
        penalty and invoice.
      </p>
      {errorText && (
        <ProblemNotice title="We couldn't record the return.">
          <p>{errorText}</p>
        </ProblemNotice>
      )}
      {serverErrors.length > 0 && (
        <ProblemNotice title="The return needs these changes.">
          <ul>
            {serverErrors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </ProblemNotice>
      )}
      <form
        className="desk-form"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <section className="desk-section" aria-labelledby="desk-return-details">
          <h2 id="desk-return-details">Return details</h2>
          <p>
            Planned return: {dateTime(rental.end)} · Branch{" "}
            {rental.return_branch ?? "not listed"}
          </p>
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
              onChange={(event) => setOdometer(event.target.value)}
            />
            <div className="yu-field">
              <label htmlFor="return-fuel">Fuel level</label>
              <select
                id="return-fuel"
                name="fuel"
                value={fuel}
                onChange={(event) =>
                  setFuel(event.target.value as (typeof FUEL_LEVELS)[number])
                }
              >
                {FUEL_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="desk-static-value">
            Returning branch: <strong>{branch}</strong>{" "}
            <span>(your assigned branch)</span>
          </p>
        </section>
        <RentalPhotoFields
          heading="Return photos"
          files={files}
          errors={fieldErrors}
          onChange={(angle, file) =>
            setFiles((value) => ({ ...value, [angle]: file }))
          }
        />
        <section className="desk-section" aria-labelledby="desk-damage-title">
          <h2 id="desk-damage-title">Damage (optional)</h2>
          <label className="desk-check">
            <input
              type="checkbox"
              checked={damage}
              onChange={(event) => setDamage(event.target.checked)}
            />{" "}
            Record damage
          </label>
          {damage && (
            <div className="desk-fields">
              <div className="yu-field">
                <label htmlFor="damage-severity">Severity</label>
                <select
                  id="damage-severity"
                  name="severity"
                  value={severity}
                  onChange={(event) =>
                    setSeverity(event.target.value as typeof severity)
                  }
                >
                  <option value="MINOR">Minor</option>
                  <option value="MODERATE">Moderate</option>
                  <option value="SEVERE">Severe</option>
                </select>
              </div>
              <div className="yu-field">
                <label htmlFor="damage-notes">What happened?</label>
                <textarea
                  id="damage-notes"
                  name="damage_notes"
                  rows={3}
                  maxLength={2000}
                  value={damageNotes}
                  aria-invalid={fieldErrors.damageNotes ? true : undefined}
                  aria-describedby={
                    fieldErrors.damageNotes ? "damage-notes-error" : undefined
                  }
                  onChange={(event) => setDamageNotes(event.target.value)}
                />
                {fieldErrors.damageNotes && (
                  <span id="damage-notes-error" className="yu-field-error">
                    {fieldErrors.damageNotes}
                  </span>
                )}
              </div>
              <Field
                label="Damage photo (optional)"
                name="damage_photo"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                error={fieldErrors.damagePhoto}
                onChange={(event) =>
                  setDamagePhoto(event.target.files?.[0] ?? null)
                }
              />
            </div>
          )}
        </section>
        <div className="desk-actions">
          <button
            className="desk-button is-primary"
            type="submit"
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? "Saving return…" : "Record return"}
          </button>
          <Link className="desk-button is-secondary" href="/desk">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}

function ReturnReceipt({ result }: { result: ReturnResult }) {
  return (
    <section
      className="desk-page"
      aria-labelledby="desk-return-receipt"
      aria-live="polite"
    >
      <div className="desk-page-heading">
        <div>
          <h1 id="desk-return-receipt">Return recorded</h1>
          <p>
            {dateTime(result.returned_at)} · Branch {result.return_branch}
          </p>
        </div>
        <span className="desk-status is-done">{result.status}</span>
      </div>
      <dl className="desk-result-facts">
        <div>
          <dt>Odometer</dt>
          <dd>{result.odometer_km?.toLocaleString("en-PH")} km</dd>
        </div>
        <div>
          <dt>Hours late</dt>
          <dd>{result.hours_late}</dd>
        </div>
      </dl>
      {result.dropoff_pending && (
        <p className="desk-pending">
          The cross-branch fee is still to be set. No fee was charged.
        </p>
      )}
      {result.return_invoice ? (
        <section className="desk-section" aria-labelledby="desk-return-invoice">
          <h2 id="desk-return-invoice">Return invoice</h2>
          <p className="desk-total">
            {result.return_invoice.amount === undefined
              ? "Amount unavailable"
              : `PHP ${formatPeso(result.return_invoice.amount)}`}
          </p>
          <p>Status: {result.return_invoice.status}</p>
          <ul className="desk-invoice-lines">
            {(result.return_invoice.lines ?? []).map((line) => (
              <li key={line.id}>
                <span>
                  {line.code.replaceAll("_", " ")}
                  {line.hours_late !== undefined
                    ? ` · ${line.hours_late} h`
                    : ""}
                </span>
                <strong>
                  {line.amount === null
                    ? "To be set"
                    : line.amount === undefined
                      ? "Amount unavailable"
                      : `PHP ${formatPeso(line.amount)}`}
                </strong>
              </li>
            ))}
          </ul>
          <p className="desk-muted">
            Invoice reference:{" "}
            <span translate="no">{result.return_invoice.invoice_id}</span>
          </p>
        </section>
      ) : (
        <p className="desk-pending">No return invoice was created.</p>
      )}
      <Link className="desk-button is-primary" href="/desk">
        Back to Today
      </Link>
    </section>
  );
}
