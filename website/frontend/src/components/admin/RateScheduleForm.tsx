"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import {
  api,
  type RateCard,
  type RateScheduleRequest,
  type RatesScheduled,
} from "@/api";
import { DateTimePicker } from "@/components/search/DateTimePicker";
import { addDays, manilaToday } from "@/components/search/datetime";
import { ConfirmDialog } from "@/components/staff/ConfirmDialog";
import { Field } from "@/components/you/Field";
import {
  ROWS,
  buildRequest,
  currentRates,
  dailyKey,
  formatDay,
  hourlyKey,
  initialValues,
  pesoCents,
  rateFailure,
  rateText,
  rowLabel,
  type RateFailure,
} from "./rate-form";
import "./admin.css";

type Phase = "editing" | "confirming" | "sending";
type FocusTarget = { kind: "summary" | "result"; n: number };

const DATE_ID = "rates-from";
const noopSubscribe = () => () => {};

/** The label of an error, for the summary: the date, or the row it belongs to. */
function errorLabel(name: string, msg: string): string {
  if (name === "effective_from") return msg;
  const row = ROWS.find((r) => name.startsWith(`${r.key}.`));
  return row ? `${rowLabel(row.branch, row.vehicleClass)}: ${msg}` : msg;
}

/**
 * The owner schedules new rates from a future day. Only changed rows are sent. The server
 * checks and prices everything; this form shows its answer and mirrors only the bounds.
 */
export function RateScheduleForm({ card }: { card: RateCard }) {
  const titleId = useId();
  const current = useMemo(() => currentRates(card), [card]);
  const prefill = useMemo(() => initialValues(current), [current]);
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

  const [values, setValues] = useState(prefill);
  const [date, setDate] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("editing");
  const [pending, setPending] = useState<RateScheduleRequest | null>(null);
  const [result, setResult] = useState<RatesScheduled | null>(null);
  const [resultDate, setResultDate] = useState("");
  const [failure, setFailure] = useState<RateFailure | null>(null);
  const [focusAfter, setFocusAfter] = useState<FocusTarget | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  // Runs after the dialog's own cleanup has given focus back to its opener.
  useEffect(() => {
    if (!focusAfter) return;
    (focusAfter.kind === "result"
      ? resultHeadingRef
      : summaryRef
    ).current?.focus();
  }, [focusAfter]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (phase !== "editing") return;
    const built = buildRequest(values, current, date);
    const next = { ...built.errors };
    if (!date)
      next.effective_from = "Choose the first day the new rates apply.";
    else if (date <= manilaToday())
      next.effective_from = "Choose a day after today.";
    setErrors(next);
    setFormError(built.formError);
    setFailure(null);
    setResult(null);
    if (Object.keys(next).length > 0 || built.formError || !built.body) {
      setFocusAfter((f) => ({ kind: "summary", n: (f?.n ?? 0) + 1 }));
      return;
    }
    setPending({ ...built.body, effective_from: date });
    setPhase("confirming");
  }

  async function confirm() {
    if (!pending || phase !== "confirming") return;
    setPhase("sending");
    try {
      const done = await api.putRates(pending);
      setResult(done);
      setResultDate(done.effective_from ?? pending.effective_from);
      setValues(prefill);
      setDate("");
      setErrors({});
      setFormError(null);
      setFailure(null);
      setPending(null);
      setPhase("editing");
      setFocusAfter((f) => ({ kind: "result", n: (f?.n ?? 0) + 1 }));
    } catch (error) {
      const why = rateFailure(error, pending.rates, pending.effective_from);
      setFailure(why);
      setErrors(why.fields ?? {});
      setFormError(null);
      setPending(null);
      setPhase("editing");
      setFocusAfter((f) => ({ kind: "summary", n: (f?.n ?? 0) + 1 }));
    }
  }

  function setValue(name: string, value: string) {
    setValues((v) => ({ ...v, [name]: value }));
    setErrors((e) => {
      if (!(name in e)) return e;
      const rest = { ...e };
      delete rest[name];
      return rest;
    });
  }

  function focusField(name: string) {
    if (name === "effective_from") document.getElementById(DATE_ID)?.focus();
    else
      formRef.current
        ?.querySelector<HTMLInputElement>(`[name="${name}"]`)
        ?.focus();
  }

  const errorNames = [
    ...(errors.effective_from ? ["effective_from"] : []),
    ...ROWS.flatMap((r) => [dailyKey(r.key), hourlyKey(r.key)]).filter(
      (n) => errors[n],
    ),
  ];
  const showSummary = failure !== null || errorNames.length > 0 || !!formError;

  return (
    <section aria-labelledby={titleId} className="desk-section admin-rate-form">
      <h2 className="admin-subhead" id={titleId}>
        Schedule new rates
      </h2>
      <p className="desk-muted">
        Change the rows you want. Only changed rows are sent. Scheduled rates
        start on the day you pick (Manila time) and cannot be edited or
        cancelled afterwards.
      </p>

      {result && (
        <div className="admin-result" role="status">
          <h2 className="admin-subhead" ref={resultHeadingRef} tabIndex={-1}>
            Rates scheduled from {formatDay(resultDate)}
          </h2>
          {(result.scheduled?.length ?? 0) > 0 && (
            <ul>
              {result.scheduled?.map((r, i) => (
                <li key={`s-${i}`}>
                  {`${rowLabel(r.branch ?? "", r.vehicle_class ?? "")}: ${rateText(r.daily_rate, r.overdue_hourly_rate)}${
                    r.previous
                      ? ` (before: ${rateText(r.previous.daily_rate, r.previous.overdue_hourly_rate)}${
                          r.previous.effective_from
                            ? `, from ${formatDay(r.previous.effective_from)}`
                            : ""
                        })`
                      : " (first rate for this row)"
                  }`}
                </li>
              ))}
            </ul>
          )}
          {(result.unchanged?.length ?? 0) > 0 && (
            <>
              <h3>
                Already scheduled with the same values (nothing new saved)
              </h3>
              <ul>
                {result.unchanged?.map((r, i) => (
                  <li key={`u-${i}`}>
                    {`${rowLabel(r.branch ?? "", r.vehicle_class ?? "")}: ${rateText(r.daily_rate, r.overdue_hourly_rate)}`}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {showSummary && (
        <div
          className="admin-error-summary"
          ref={summaryRef}
          role="alert"
          tabIndex={-1}
        >
          {failure ? (
            <>
              <strong>{failure.title}</strong>
              <p>{failure.detail}</p>
            </>
          ) : (
            <strong>Fix these before you go on:</strong>
          )}
          {formError && <p>{formError}</p>}
          {errorNames.length > 0 && (
            <ul>
              {errorNames.map((name) => (
                <li key={name}>
                  <button onClick={() => focusField(name)} type="button">
                    {errorLabel(name, errors[name])}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <form
        aria-labelledby={titleId}
        method="post"
        noValidate
        onSubmit={submit}
        ref={formRef}
      >
        <DateTimePicker
          error={errors.effective_from}
          getMin={() => addDays(manilaToday(), 1)}
          id={DATE_ID}
          invalid={!!errors.effective_from}
          label="First day the new rates apply"
          mode="date"
          name="effective_from"
          onChange={(v) => {
            setDate(v);
            setErrors((e) => {
              if (!("effective_from" in e)) return e;
              const rest = { ...e };
              delete rest.effective_from;
              return rest;
            });
          }}
          value={date}
        />

        <div className="desk-table-wrap">
          <table className="desk-table admin-rate-grid">
            <caption className="sr-only">
              New rates by branch and class, PHP
            </caption>
            <thead>
              <tr>
                <th scope="col">Branch and class</th>
                <th scope="col">In force now</th>
                <th scope="col">New per day</th>
                <th scope="col">New late per hour</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => {
                const label = rowLabel(row.branch, row.vehicleClass);
                const cur = current[row.key];
                const dKey = dailyKey(row.key);
                const hKey = hourlyKey(row.key);
                return (
                  <tr key={row.key}>
                    <th scope="row">{label}</th>
                    <td>
                      {cur
                        ? `Now: ${rateText(cur.daily, cur.hourly)}`
                        : "No current rate"}
                    </td>
                    <td>
                      <Field
                        autoComplete="off"
                        error={errors[dKey]}
                        inputMode="decimal"
                        label="Per day, PHP"
                        name={dKey}
                        onChange={(e) => setValue(dKey, e.target.value)}
                        type="text"
                        value={values[dKey] ?? ""}
                      />
                    </td>
                    <td>
                      <Field
                        autoComplete="off"
                        error={errors[hKey]}
                        inputMode="decimal"
                        label="Late per hour, PHP"
                        name={hKey}
                        onChange={(e) => setValue(hKey, e.target.value)}
                        type="text"
                        value={values[hKey] ?? ""}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="desk-actions">
          <button
            className="desk-button is-primary"
            disabled={!hydrated}
            type="submit"
          >
            Review new rates
          </button>
        </div>
      </form>

      {pending && phase !== "editing" && (
        <ConfirmDialog
          body={
            <>
              <p>From {formatDay(pending.effective_from)}:</p>
              <ul className="admin-rate-lines">
                {pending.rates.map((r) => {
                  const cur = current[`${r.branch}.${r.vehicle_class}`];
                  return (
                    <li key={`${r.branch}.${r.vehicle_class}`}>
                      {`${rowLabel(r.branch, r.vehicle_class)}: PHP ${pesoCents(r.daily_rate)} a day, PHP ${pesoCents(r.overdue_hourly_rate)} an hour late${
                        cur
                          ? ` (now PHP ${pesoCents(cur.daily)} / PHP ${pesoCents(cur.hourly)})`
                          : ""
                      }`}
                    </li>
                  );
                })}
              </ul>
              <p>
                <strong>
                  Once saved, these rates cannot be edited or cancelled. To
                  change them later, schedule a later date.
                </strong>
              </p>
            </>
          }
          busy={phase === "sending"}
          busyLabel="Scheduling…"
          cancelLabel="Go back"
          confirmLabel="Schedule rates"
          onCancel={() => {
            setPending(null);
            setPhase("editing");
          }}
          onConfirm={() => void confirm()}
          title="Schedule these rates?"
        />
      )}
    </section>
  );
}
