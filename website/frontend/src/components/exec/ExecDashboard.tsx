"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  api,
  ApiProblem,
  type BranchCode,
  type Dashboard,
  type FleetStatus,
} from "@/api";
import { BRANCH_CODES, VEHICLE_STATUSES } from "@/api/types";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { DateTimePicker } from "@/components/search/DateTimePicker";
import { addDays, addMonths, manilaToday } from "@/components/search/datetime";
import { branchLabel } from "@/components/site/branch-labels";
import { commonNotice, type Notice } from "@/components/you/problem-text";
import "@/components/desk/desk.css";
import "./exec.css";
import { ExecTables } from "./ExecTables";
import {
  BAND_TEXT,
  FleetChart,
  StatusSwatch,
  STATUS_TEXT,
  UtilisationChart,
  groupLabel,
} from "./ExecCharts";
import { formatCount, formatPct, formatPhp } from "./exec-format";

type Report = { dashboard: Dashboard; fleet: FleetStatus };
type View =
  | { kind: "loading" }
  | { kind: "ready"; report: Report }
  | { kind: "problem"; notice: Notice };
type CsvType = "bookings" | "payments";

/** Default period: the current month in Asia/Manila. Date text only, no money maths. */
function defaultPeriod() {
  const first = `${manilaToday().slice(0, 8)}01`;
  return { from: first, to: addDays(addMonths(first, 1), -1) };
}

function toNotice(error: unknown): Notice {
  if (error instanceof ApiProblem) {
    if (error.status === 403)
      return { title: "Your role cannot see this report." };
    if (error.status === 422)
      return {
        title: "We couldn't use that period.",
        detail: error.problem.detail || "Check the dates and try again.",
      };
  }
  return (
    commonNotice(error) ?? {
      title: "We couldn't load the report.",
      detail: "Try again in a moment.",
    }
  );
}

export function ExecDashboard() {
  const { status } = useSession();
  const [initial] = useState(defaultPeriod);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [branch, setBranch] = useState<BranchCode | "">("");
  const [query, setQuery] = useState({
    from: initial.from,
    to: initial.to,
    branch: "" as BranchCode | "",
  });
  const [view, setView] = useState<View>({ kind: "loading" });
  const [exporting, setExporting] = useState<CsvType | null>(null);
  const [exportMsg, setExportMsg] = useState<
    { ok: true; text: string } | { ok: false; notice: Notice } | null
  >(null);

  const load = useCallback(async () => {
    setView({ kind: "loading" });
    try {
      const [dashboard, fleet] = await Promise.all([
        api.reportDashboard({
          from: query.from,
          to: query.to,
          ...(query.branch ? { branch: query.branch } : {}),
        }),
        api.reportFleetStatus(),
      ]);
      setView({ kind: "ready", report: { dashboard, fleet } });
    } catch (error) {
      setView({ kind: "problem", notice: toNotice(error) });
    }
  }, [query]);

  useEffect(() => {
    if (status === "authenticated") void Promise.resolve().then(load);
  }, [status, load]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setQuery({ from, to, branch });
  }

  async function exportCsv(type: CsvType) {
    setExporting(type);
    setExportMsg(null);
    try {
      const text = await api.reportExportCsv({ type, from, to });
      const name = `yb-rental-${type}_${from}_to_${to}.csv`;
      const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportMsg({ ok: true, text: `Downloaded ${name}` });
    } catch (error) {
      setExportMsg({ ok: false, notice: toNotice(error) });
    } finally {
      setExporting(null);
    }
  }

  const report = view.kind === "ready" ? view.report : null;

  return (
    <section className="desk-page exec-page" aria-labelledby="exec-title">
      <div className="desk-page-heading">
        <div>
          <h1 id="exec-title">Executive dashboard</h1>
          {!report && <p aria-hidden="true">&nbsp;</p>}
          {report && (
            <p>
              {report.dashboard.period.from} to {report.dashboard.period.to} ·{" "}
              {report.dashboard.period.timezone} ·{" "}
              {report.dashboard.branch
                ? branchLabel(report.dashboard.branch)
                : "All branches"}
            </p>
          )}
        </div>
      </div>

      <form className="exec-filters" onSubmit={onSubmit} noValidate>
        <DateTimePicker
          id="exec-from"
          name="from"
          label="From"
          mode="date"
          value={from}
          onChange={setFrom}
        />
        <DateTimePicker
          id="exec-to"
          name="to"
          label="To"
          mode="date"
          value={to}
          onChange={setTo}
        />
        <div className="exec-branch">
          <label htmlFor="exec-branch">Branch</label>
          <select
            id="exec-branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value as BranchCode | "")}
          >
            <option value="">All branches</option>
            {BRANCH_CODES.map((code) => (
              <option key={code} value={code}>
                {code} · {branchLabel(code)}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="desk-button is-primary">
          Show report
        </button>
      </form>

      {view.kind === "loading" && (
        <div
          className="desk-skeleton exec-skeleton"
          role="status"
          aria-busy="true"
        >
          Loading the report…
        </div>
      )}

      {view.kind === "problem" && (
        <ProblemNotice title={view.notice.title}>
          {view.notice.detail && <p>{view.notice.detail}</p>}
        </ProblemNotice>
      )}

      {report && <ReportBody report={report} />}

      <section className="desk-section" aria-labelledby="exec-export">
        <h2 id="exec-export">Export CSV</h2>
        <p>
          Downloads the rows for the dates chosen above, exactly as the server
          sends them.
        </p>
        <div className="exec-actions">
          {(["bookings", "payments"] as const).map((type) => (
            <button
              key={type}
              type="button"
              className="desk-button is-secondary"
              disabled={exporting !== null}
              onClick={() => void exportCsv(type)}
            >
              {type === "bookings"
                ? "Export bookings CSV"
                : "Export payments CSV"}
            </button>
          ))}
        </div>
        <div aria-live="polite" className="exec-export-msg">
          {exportMsg?.ok && <p role="status">{exportMsg.text}</p>}
        </div>
        {exportMsg && !exportMsg.ok && (
          <ProblemNotice title={exportMsg.notice.title}>
            {exportMsg.notice.detail && <p>{exportMsg.notice.detail}</p>}
          </ProblemNotice>
        )}
      </section>
    </section>
  );
}

function ReportBody({ report }: { report: Report }) {
  const { dashboard: d, fleet } = report;
  const util = d.utilisation;
  const [lo, hi] = d.target_band_pct;
  const empty =
    util.length === 0 && d.bookings.created === 0 && d.revenue.paid === 0;

  const tiles: { label: string; value: string; note?: string }[] = [
    { label: "Net revenue", value: formatPhp(d.revenue.net) },
    { label: "Paid", value: formatPhp(d.revenue.paid) },
    { label: "Refunded", value: formatPhp(d.revenue.refunded) },
    { label: "Reservation payments", value: formatPhp(d.revenue.reservation) },
    { label: "Return payments", value: formatPhp(d.revenue.return) },
    { label: "Bookings created", value: formatCount(d.bookings.created) },
    { label: "Confirmed", value: formatCount(d.bookings.confirmed) },
    { label: "Cancelled", value: formatCount(d.bookings.cancelled) },
    { label: "Expired", value: formatCount(d.bookings.expired) },
    { label: "Overdue vehicles", value: formatCount(d.overdue.count) },
    {
      label: "Unpaid return charges",
      value: formatPhp(d.outstanding_return_charges.amount),
      note: `${formatCount(d.outstanding_return_charges.count)} invoices`,
    },
  ];

  return (
    <>
      {empty && (
        <p className="desk-empty" role="status">
          No activity was reported for this period.
        </p>
      )}
      <section className="desk-section" aria-labelledby="exec-numbers">
        <h2 id="exec-numbers">Headline numbers</h2>
        <dl className="exec-tiles">
          {tiles.map((t) => (
            <div key={t.label} className="exec-tile">
              <dt>{t.label}</dt>
              <dd>
                {t.value}
                {t.note && <span>{t.note}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="desk-section" aria-labelledby="exec-util">
        <h2 id="exec-util">Utilisation by branch and class</h2>
        <p className="exec-summary">
          Target band: {formatPct(lo)} to {formatPct(hi)}.{" "}
          {util
            .map(
              (r) =>
                `${groupLabel(r.branch, r.vehicle_class)}: ${
                  r.utilisation_pct === null
                    ? "no data"
                    : formatPct(r.utilisation_pct)
                } (${BAND_TEXT[r.band].toLowerCase()}).`,
            )
            .join(" ")}
        </p>
        {util.length > 0 && (
          <div
            className="exec-chart"
            tabIndex={0}
            role="region"
            aria-label="Utilisation chart"
          >
            <UtilisationChart rows={util} target={d.target_band_pct} />
          </div>
        )}
      </section>

      <section className="desk-section" aria-labelledby="exec-fleet">
        <h2 id="exec-fleet">Fleet status</h2>
        <p className="exec-summary">
          Vehicles right now, all branches, by branch, class and status.{" "}
          {fleet.items
            .map(
              (i) =>
                `${groupLabel(i.branch, i.vehicle_class)} ${STATUS_TEXT[i.status].toLowerCase()}: ${formatCount(i.count)}.`,
            )
            .join(" ")}
        </p>
        {fleet.items.length > 0 && (
          <>
            <ul className="exec-legend" aria-label="Status key">
              {VEHICLE_STATUSES.map((s) => (
                <li key={s}>
                  <StatusSwatch status={s} /> {STATUS_TEXT[s]}
                </li>
              ))}
            </ul>
            <div
              className="exec-chart"
              tabIndex={0}
              role="region"
              aria-label="Fleet status chart"
            >
              <FleetChart items={fleet.items} />
            </div>
          </>
        )}
      </section>

      <ExecTables dashboard={d} fleet={fleet} />
    </>
  );
}
