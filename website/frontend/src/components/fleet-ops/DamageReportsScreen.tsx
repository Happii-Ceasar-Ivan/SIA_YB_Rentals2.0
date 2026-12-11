"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  ApiProblem,
  type BranchCode,
  type DamageReport,
  type DamageReportsQuery,
  type DamageSeverity,
} from "@/api";
import { BRANCH_CODES } from "@/api/types";
import type { Notice } from "@/components/you/problem-text";
import { FleetLoading, FleetProblem } from "./FleetStatus";
import { fleetNotice } from "./fleet-problem";
import { branchLabel, CLASS_NAME } from "./labels";
import "@/components/desk/desk.css";
import "./fleet-ops.css";

const SEVERITIES: DamageSeverity[] = ["MINOR", "MODERATE", "SEVERE"];
const SEVERITY_LABEL: Record<DamageSeverity, string> = {
  MINOR: "Minor",
  MODERATE: "Moderate",
  SEVERE: "Severe",
};

const whenFormat = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeZone: "Asia/Manila",
});

function whenLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : whenFormat.format(date);
}

function className(code: string): string {
  return (CLASS_NAME as Record<string, string>)[code] ?? code;
}

/** The 403 names who may open this list; every other failure uses the fleet wording. */
function damageNotice(err: unknown): Notice {
  if (err instanceof ApiProblem && err.status === 403)
    return {
      title: "Only fleet admins can open damage reports.",
      detail: err.problem.detail || "Ask an IT admin if this is wrong.",
    };
  return fleetNotice(err, "read");
}

type Loaded =
  | { kind: "ready"; items: DamageReport[]; total: number }
  | { kind: "error"; notice: Notice };
type State = { kind: "loading" } | Loaded;

/**
 * Loads GET /damage-reports. A filter change starts again at offset 0; "Load more" asks
 * for offset = rows shown and appends. An answer for an older query is ignored. The
 * answer is tagged with its filters, so a stale one reads as "loading".
 */
function useDamageReports(severity: string, branch: string) {
  const key = `${severity}|${branch}`;
  const [answer, setAnswer] = useState<{ key: string; value: Loaded } | null>(
    null,
  );
  const [more, setMore] = useState<{ busy: boolean; notice: Notice | null }>({
    busy: false,
    notice: null,
  });
  const latest = useRef(0);

  const queryOf = useCallback(
    (offset?: number): DamageReportsQuery => ({
      ...(severity && { severity: severity as DamageSeverity }),
      ...(branch && { branch: branch as BranchCode }),
      ...(offset && { offset }),
    }),
    [severity, branch],
  );

  const load = useCallback(async () => {
    const mine = ++latest.current;
    let value: Loaded;
    try {
      const page = await api.listDamageReports(queryOf());
      value = { kind: "ready", items: page.items, total: page.total };
    } catch (err) {
      value = { kind: "error", notice: damageNotice(err) };
    }
    if (mine !== latest.current) return;
    setMore({ busy: false, notice: null });
    setAnswer({ key, value });
  }, [key, queryOf]);

  useEffect(() => {
    void load();
    const counter = latest;
    return () => {
      counter.current++;
    };
  }, [load]);

  const reload = useCallback(() => {
    setAnswer(null);
    return load();
  }, [load]);

  const state = useMemo<State>(
    () => (answer && answer.key === key ? answer.value : { kind: "loading" }),
    [answer, key],
  );

  const loadMore = useCallback(async () => {
    if (state.kind !== "ready") return;
    const mine = ++latest.current;
    setMore({ busy: true, notice: null });
    try {
      const page = await api.listDamageReports(queryOf(state.items.length));
      if (mine !== latest.current) return;
      setAnswer({
        key,
        value: {
          kind: "ready",
          items: [...state.items, ...page.items],
          total: page.total,
        },
      });
      setMore({ busy: false, notice: null });
    } catch (err) {
      if (mine === latest.current)
        setMore({ busy: false, notice: damageNotice(err) });
    }
  }, [state, key, queryOf]);

  return { state, more, reload, loadMore };
}
export function DamageReportsScreen() {
  const [severity, setSeverity] = useState<DamageSeverity | "">("");
  const [branch, setBranch] = useState<BranchCode | "">("");
  const { state, more, reload, loadMore } = useDamageReports(severity, branch);

  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <div>
          <h1>Damage reports</h1>
          <p>Damage recorded when cars came back, as the server sent it.</p>
        </div>
      </div>

      <form
        aria-label="Filter damage reports"
        className="fo-filters fo-filters-two"
        onSubmit={(event) => event.preventDefault()}
        role="search"
      >
        <div className="desk-field">
          <label htmlFor="fo-dmg-severity">Severity</label>
          <select
            id="fo-dmg-severity"
            onChange={(e) => setSeverity(e.target.value as DamageSeverity | "")}
            value={severity}
          >
            <option value="">All severities</option>
            {SEVERITIES.map((code) => (
              <option key={code} value={code}>
                {SEVERITY_LABEL[code]}
              </option>
            ))}
          </select>
        </div>
        <div className="desk-field">
          <label htmlFor="fo-dmg-branch">Branch</label>
          <select
            id="fo-dmg-branch"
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
      </form>

      {state.kind === "loading" && (
        <FleetLoading label="Loading damage reports…" />
      )}
      {state.kind === "error" && (
        <FleetProblem notice={state.notice} onRetry={() => void reload()} />
      )}
      {state.kind === "ready" && (
        <>
          {state.total > 0 && (
            <p className="desk-muted" role="status" aria-live="polite">
              {state.items.length} of {state.total} reports shown
            </p>
          )}
          {state.items.length === 0 ? (
            <p className="desk-empty" role="status" aria-live="polite">
              No damage reports match.
            </p>
          ) : (
            <div
              aria-label="Damage reports list"
              className="desk-table-wrap"
              role="region"
              tabIndex={0}
            >
              <table className="desk-table" aria-label="Damage reports">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Plate</th>
                    <th scope="col">Class</th>
                    <th scope="col">Severity</th>
                    <th scope="col">Returned at</th>
                    <th scope="col">Photos</th>
                    <th scope="col">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {state.items.map((d) => (
                    <tr key={d.id}>
                      <td>{whenLabel(d.created_at)}</td>
                      <td>{d.plate}</td>
                      <td>{className(d.vehicle_class)}</td>
                      <td>
                        <span
                          className={`desk-status fo-severity is-${d.severity.toLowerCase()}`}
                        >
                          {SEVERITY_LABEL[d.severity]}
                        </span>
                      </td>
                      <td>{branchLabel(d.return_branch)}</td>
                      <td className="desk-numeric">{d.photo_count}</td>
                      <td className="fo-notes">{d.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {more.notice && (
            <FleetProblem
              notice={more.notice}
              onRetry={() => void loadMore()}
            />
          )}
          {state.items.length < state.total && !more.notice && (
            <div className="desk-actions">
              <button
                className="desk-button is-secondary"
                disabled={more.busy}
                onClick={() => void loadMore()}
                type="button"
              >
                {more.busy ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
