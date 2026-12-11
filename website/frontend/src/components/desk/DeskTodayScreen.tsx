"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  api,
  ApiProblem,
  type Maintenance,
  type RentalSummary,
  type TodayBoard,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { commonNotice } from "@/components/you/problem-text";
import { sessionBranch } from "./session-branch";
import "./desk.css";

type BoardState =
  | { kind: "loading" }
  | {
      kind: "ready";
      board: TodayBoard;
      maintenance: Record<number, Maintenance | null>;
    }
  | { kind: "error"; message: string }
  | { kind: "missing" };

function timeLabel(value: string | undefined): string {
  if (!value) return "Time unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Manila",
  }).format(date);
}

function dayLabel(value: string | undefined): string {
  if (!value) return "Today";
  const date = new Date(`${value}T00:00:00+08:00`);
  return Number.isNaN(date.valueOf())
    ? "Today"
    : new Intl.DateTimeFormat("en-PH", {
        dateStyle: "full",
        timeZone: "Asia/Manila",
      }).format(date);
}

function plainApiError(error: unknown): string {
  if (error instanceof ApiProblem && error.status === 403)
    return "Your account cannot open this desk board.";
  if (error instanceof ApiProblem && error.status === 404)
    return "This branch board is unavailable to your account.";
  return commonNotice(error)?.detail ?? "Try again in a moment.";
}

export function DeskTodayScreen() {
  const { status, user } = useSession();
  const [state, setState] = useState<BoardState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const branch =
    user?.role === "branch_staff" ? sessionBranch(user.branch) : null;

  const load = useCallback(async () => {
    if (status !== "authenticated" || user?.role !== "branch_staff" || !branch)
      return;
    setState({ kind: "loading" });
    try {
      const board = await api.branchToday(branch);
      const rows = [
        ...(board.pickups ?? []),
        ...(board.returns ?? []),
        ...(board.overdue ?? []),
      ];
      const vehicleIds = [
        ...new Set(
          rows.flatMap((row) =>
            row.pickup_branch === branch && typeof row.vehicle_id === "number"
              ? [row.vehicle_id]
              : [],
          ),
        ),
      ];
      const pairs = await Promise.all(
        vehicleIds.map(async (id) => {
          try {
            return [id, await api.maintenance(id)] as const;
          } catch {
            return [id, null] as const;
          }
        }),
      );
      setState({
        kind: "ready",
        board,
        maintenance: Object.fromEntries(pairs),
      });
    } catch (error) {
      if (
        error instanceof ApiProblem &&
        (error.status === 403 || error.status === 404)
      )
        setState({ kind: "missing" });
      else setState({ kind: "error", message: plainApiError(error) });
    }
  }, [branch, status, user?.role]);

  useEffect(() => {
    if (status === "authenticated" && user?.role === "branch_staff")
      void Promise.resolve().then(load);
  }, [attempt, load, status, user?.role]);

  if (status === "unknown")
    return (
      <div className="desk-skeleton" role="status">
        Checking staff access…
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
  if (state.kind === "loading")
    return (
      <div className="desk-skeleton" role="status" aria-busy="true">
        Loading Today’s board…
      </div>
    );
  if (state.kind === "missing")
    return (
      <ProblemNotice title="This branch board is unavailable.">
        <p>Ask your manager to check your staff account’s branch.</p>
      </ProblemNotice>
    );
  if (state.kind === "error")
    return (
      <ProblemNotice title="We couldn't load Today’s board.">
        <p>{state.message}</p>
        <button
          type="button"
          className="desk-button is-secondary"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Try again
        </button>
      </ProblemNotice>
    );

  const { board, maintenance } = state;
  return (
    <section className="desk-page" aria-labelledby="desk-today-title">
      <div className="desk-page-heading">
        <div>
          <h1 id="desk-today-title">Today at {board.branch ?? branch}</h1>
          <p>
            {dayLabel(board.date)} · {board.timezone ?? "Asia/Manila"}
          </p>
        </div>
        <button
          type="button"
          className="desk-button is-secondary"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Refresh board
        </button>
      </div>
      <div className="desk-board-counts" aria-label="Today’s rental totals">
        <p>
          <strong>{board.counts?.pickups ?? "—"}</strong>
          <span>Pickups</span>
        </p>
        <p>
          <strong>{board.counts?.returns ?? "—"}</strong>
          <span>Returns</span>
        </p>
        <p>
          <strong>{board.counts?.overdue ?? "—"}</strong>
          <span>Overdue</span>
        </p>
      </div>
      <BoardSection
        title="Pickups"
        empty="No pickups are scheduled for this day."
        rows={board.pickups ?? []}
        kind="pickup"
        branch={branch!}
        maintenance={maintenance}
      />
      <BoardSection
        title="Returns"
        empty="No returns are scheduled for this day."
        rows={board.returns ?? []}
        kind="return"
        branch={branch!}
        maintenance={maintenance}
      />
      <BoardSection
        title="Overdue"
        empty="No rentals are overdue."
        rows={board.overdue ?? []}
        kind="overdue"
        branch={branch!}
        maintenance={maintenance}
      />
    </section>
  );
}

function BoardSection({
  title,
  empty,
  rows,
  kind,
  branch,
  maintenance,
}: {
  title: string;
  empty: string;
  rows: RentalSummary[];
  kind: "pickup" | "return" | "overdue";
  branch: string;
  maintenance: Record<number, Maintenance | null>;
}) {
  return (
    <section className="desk-section" aria-labelledby={`desk-${kind}-title`}>
      <div className="desk-section-heading">
        <h2 id={`desk-${kind}-title`}>{title}</h2>
        <span className="desk-section-count">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <p className="desk-empty">{empty}</p>
      ) : (
        <div
          className="desk-table-wrap"
          tabIndex={0}
          aria-label={`${title} list`}
        >
          <table className="desk-table desk-table--stack">
            <thead>
              <tr>
                <th scope="col">Vehicle</th>
                <th scope="col">Time</th>
                <th scope="col">Status</th>
                <th scope="col">PMS</th>
                {kind === "overdue" && <th scope="col">Late</th>}
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const pms =
                  typeof row.vehicle_id === "number"
                    ? maintenance[row.vehicle_id]
                    : null;
                const action = row.rental_id
                  ? kind === "pickup"
                    ? {
                        href: `/desk/release/${encodeURIComponent(row.rental_id)}`,
                        label: "Prepare release",
                      }
                    : {
                        href: `/desk/return/${encodeURIComponent(row.rental_id)}`,
                        label: "Record return",
                      }
                  : null;
                return (
                  <tr key={row.rental_id ?? `${kind}-${index}`}>
                    <td data-label="Vehicle">
                      <strong>{row.plate ?? "Plate unavailable"}</strong>
                      <span className="desk-cell-secondary">
                        {row.vehicle_class?.replaceAll("_", " ") ??
                          "Class unavailable"}
                      </span>
                    </td>
                    <td data-label="Time">
                      {timeLabel(kind === "pickup" ? row.start : row.end)}
                    </td>
                    <td data-label="Status">
                      <span
                        className={`desk-status is-${(row.status ?? "unknown").toLowerCase()}`}
                      >
                        {row.status ?? "Status unavailable"}
                      </span>
                    </td>
                    <td data-label="PMS">
                      <PmsChip
                        maintenance={pms}
                        outsideBranch={row.pickup_branch !== branch}
                      />
                    </td>
                    {kind === "overdue" && (
                      <td data-label="Late" className="desk-numeric">
                        {typeof row.hours_late_so_far === "number"
                          ? `${row.hours_late_so_far} h`
                          : "—"}
                      </td>
                    )}
                    <td data-label="Action">
                      {action && (
                        <Link className="desk-row-action" href={action.href}>
                          {action.label}
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PmsChip({
  maintenance,
  outsideBranch,
}: {
  maintenance: Maintenance | null | undefined;
  outsideBranch: boolean;
}) {
  if (outsideBranch)
    return (
      <span
        className="desk-pms is-unavailable"
        aria-label="Maintenance status is hidden outside this vehicle’s branch"
      >
        —
      </span>
    );
  if (maintenance === undefined)
    return <span className="desk-pms is-loading">Checking…</span>;
  if (!maintenance?.pms_status)
    return <span className="desk-pms is-unavailable">Unavailable</span>;
  const label = maintenance.pms_status;
  return (
    <span
      className={`desk-pms is-${label.toLowerCase()}`}
      title={
        typeof maintenance.since_pms_km === "number"
          ? `${maintenance.since_pms_km.toLocaleString("en-PH")} km since last PMS`
          : undefined
      }
    >
      {label}
      {typeof maintenance.since_pms_km === "number" && (
        <small>{maintenance.since_pms_km.toLocaleString("en-PH")} km</small>
      )}
    </span>
  );
}
