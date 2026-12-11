import {
  ApiProblem,
  SessionExpiredError,
  type RateCard,
  type RateScheduleItem,
  type RateScheduleRequest,
} from "@/api";
import { BRANCH_CODES, VEHICLE_CLASSES } from "@/api/types";
import { CLASS_NAME } from "@/components/home/classes";
import { branchLabel } from "@/components/site/branch-labels";

// Pure helpers for the owner's rate form. The server prices and decides; this file
// only mirrors the spec's bounds so an obvious slip never leaves the browser.

export interface RateRow {
  branch: (typeof BRANCH_CODES)[number];
  vehicleClass: (typeof VEHICLE_CLASSES)[number];
  key: string;
}
export interface CurrentRate {
  daily: number;
  hourly: number;
  from: string;
}
export type CurrentRates = Record<string, CurrentRate | null>;
export type RateValues = Record<string, string>;
export type AmountKind = "daily" | "hourly";

export const rowKey = (branch: string, vehicleClass: string) =>
  `${branch}.${vehicleClass}`;
export const dailyKey = (key: string) => `${key}.daily_rate`;
export const hourlyKey = (key: string) => `${key}.overdue_hourly_rate`;

export const ROWS: RateRow[] = BRANCH_CODES.flatMap((branch) =>
  VEHICLE_CLASSES.map((vehicleClass) => ({
    branch,
    vehicleClass,
    key: rowKey(branch, vehicleClass),
  })),
);

export const rowLabel = (branch: string, vehicleClass: string) =>
  `${branchLabel(branch)}, ${
    (CLASS_NAME as Record<string, string>)[vehicleClass] ?? vehicleClass
  }`;

const amountFmt = new Intl.NumberFormat("en-PH", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** 1600.5 -> "1,600.50". Formatting only; the shared formatPeso drops the decimals. */
export const pesoCents = (n: number) => amountFmt.format(n);

const dayFmt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
/** "2026-12-20" -> "20 December 2026". Display only. */
export function formatDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : dayFmt.format(d);
}

/** The rate in force today for each of the nine rows; null where the card lists none. */
export function currentRates(card: RateCard): CurrentRates {
  const out: CurrentRates = {};
  for (const row of ROWS) {
    const cls = card.classes.find((c) => c.vehicle_class === row.vehicleClass);
    const r = cls?.rates?.find((x) => x.branch === row.branch);
    out[row.key] = r
      ? {
          daily: r.daily_rate,
          hourly: r.overdue_hourly_rate,
          from: r.effective_from,
        }
      : null;
  }
  return out;
}

export function initialValues(current: CurrentRates): RateValues {
  const out: RateValues = {};
  for (const row of ROWS) {
    const cur = current[row.key];
    out[dailyKey(row.key)] = cur ? cur.daily.toFixed(2) : "";
    out[hourlyKey(row.key)] = cur ? cur.hourly.toFixed(2) : "";
  }
  return out;
}

const MAX = { daily: 100000, hourly: 10000 } as const;

/** The spec's bounds, checked in this order: format, decimals, zero, maximum. */
export function checkAmount(value: string, kind: AmountKind): string | null {
  if (!/^\d+(\.\d+)?$/.test(value))
    return "Enter an amount like 1500 or 1500.50.";
  if ((value.split(".")[1] ?? "").length > 2)
    return "Use at most two decimals.";
  const n = Number(value);
  if (n === 0) return "Enter an amount above PHP 0.";
  if (n > MAX[kind])
    return kind === "daily"
      ? "A daily rate can be at most PHP 100,000.00."
      : "A late rate can be at most PHP 10,000.00.";
  return null;
}

export interface BuiltRequest {
  errors: Record<string, string>;
  formError: string | null;
  body: RateScheduleRequest | null;
}

/** Sends only the rows that differ from today's rate (or have none). */
export function buildRequest(
  values: RateValues,
  current: CurrentRates,
  date: string,
): BuiltRequest {
  const errors: Record<string, string> = {};
  const rates: RateScheduleItem[] = [];
  for (const row of ROWS) {
    const dKey = dailyKey(row.key);
    const hKey = hourlyKey(row.key);
    const daily = (values[dKey] ?? "").trim();
    const hourly = (values[hKey] ?? "").trim();
    if (!daily && !hourly) continue;
    if (!daily || !hourly) {
      errors[daily ? hKey : dKey] = "Enter both amounts for this row.";
      continue;
    }
    const dailyError = checkAmount(daily, "daily");
    const hourlyError = checkAmount(hourly, "hourly");
    if (dailyError) errors[dKey] = dailyError;
    if (hourlyError) errors[hKey] = hourlyError;
    if (dailyError || hourlyError) continue;
    const cur = current[row.key];
    if (cur && Number(daily) === cur.daily && Number(hourly) === cur.hourly)
      continue;
    rates.push({
      branch: row.branch,
      vehicle_class: row.vehicleClass,
      daily_rate: Number(daily),
      overdue_hourly_rate: Number(hourly),
    });
  }
  if (Object.keys(errors).length > 0)
    return { errors, formError: null, body: null };
  if (rates.length === 0)
    return {
      errors,
      formError: "Change at least one rate before you schedule.",
      body: null,
    };
  return {
    errors,
    formError: null,
    body: { effective_from: date, rates },
  };
}

/** "PHP 1,600.00 a day, PHP 150.00 an hour late" */
export const rateText = (
  daily: number | undefined,
  hourly: number | undefined,
) =>
  `PHP ${daily === undefined ? "?" : pesoCents(daily)} a day, PHP ${
    hourly === undefined ? "?" : pesoCents(hourly)
  } an hour late`;

export interface RateFailure {
  title: string;
  detail: string;
  /** Field name -> message. Row fields are "QC.ECONOMY_SEDAN.daily_rate"; the date is "effective_from". */
  fields?: Record<string, string>;
}

const GENERIC: RateFailure = {
  title: "We could not confirm the change.",
  detail:
    "Reload the page and review again. Sending the same rates again is safe: the server reports them as already scheduled.",
};

const ROW_ERROR = /^rates\.(\d+)\.(daily_rate|overdue_hourly_rate)$/;

/** The server's answer in the owner's words. Every refusal says nothing was saved. */
export function rateFailure(
  err: unknown,
  sentRows: RateScheduleItem[],
  date: string,
): RateFailure {
  if (err instanceof SessionExpiredError)
    return {
      title: "Your session has ended.",
      detail: "Sign in again, then schedule the rates. Nothing was saved.",
    };
  if (!(err instanceof ApiProblem)) return GENERIC;
  const p = err.problem as Record<string, unknown> & typeof err.problem;
  switch (err.status) {
    case 401:
      return rateFailure(new SessionExpiredError(), sentRows, date);
    case 403:
      return {
        title: "Only the owner can schedule rates.",
        detail: "Nothing was saved.",
      };
    case 503:
      return {
        title: "Our system is busy.",
        detail: "Nothing was saved. Try again in a few minutes.",
      };
    case 409: {
      const title = "A different rate is already scheduled.";
      if (typeof p.branch === "string" && typeof p.vehicle_class === "string") {
        const from =
          typeof p.effective_from === "string" ? p.effective_from : date;
        return {
          title,
          detail: `${rowLabel(p.branch, p.vehicle_class)} already has another rate from ${formatDay(from)}. Nothing was saved. Pick a later date for this row.`,
        };
      }
      return {
        title,
        detail: `One of these rows already has another rate from ${formatDay(date)}. Nothing was saved. Pick a later date.`,
      };
    }
    case 422: {
      const fields: Record<string, string> = {};
      let dateIssue = /effective_from/.test(`${p.title} ${p.detail ?? ""}`);
      for (const e of p.errors ?? []) {
        const msg = e.msg ?? "";
        const m = ROW_ERROR.exec(e.field ?? "");
        const row = m ? sentRows[Number(m[1])] : undefined;
        if (m && row) {
          const name = `${rowKey(row.branch, row.vehicle_class)}.${m[2]}`;
          if (!(name in fields)) fields[name] = msg;
        } else if (e.field === "effective_from") dateIssue = true;
      }
      const hasRows = Object.keys(fields).length > 0;
      if (dateIssue && !hasRows)
        return {
          title: "The server did not accept the date.",
          detail: "Choose a day after today (Manila time). Nothing was saved.",
          fields: { effective_from: "Choose a day after today." },
        };
      if (hasRows) {
        if (dateIssue) fields.effective_from = "Choose a day after today.";
        return {
          title: "The server did not accept these rates.",
          detail: "Nothing was saved.",
          fields,
        };
      }
      const words = (p.detail || p.title).replace(/\.+$/, "");
      return {
        title: "The server did not accept these rates.",
        detail: `${words}. Nothing was saved.`,
      };
    }
    default:
      return GENERIC;
  }
}
