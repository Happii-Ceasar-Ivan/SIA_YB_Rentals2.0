"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { api, type DeskBooking } from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { checkTerm, hopTarget, searchProblemText } from "./find-text";
import { sessionBranch } from "./session-branch";
import "./desk.css";

const PAGE_SIZE = 20;
const MAX_OFFSET = 1000;

type FindState =
  | { kind: "idle" }
  | { kind: "tooShort"; message: string }
  | { kind: "loading"; more: boolean; items: DeskBooking[]; total: number }
  | {
      kind: "results";
      items: DeskBooking[];
      total: number;
      nextOffset: number;
    }
  | { kind: "empty" }
  | { kind: "problem"; title: string; detail: string };

function dateLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Manila",
  }).format(date);
}

function liveText(state: FindState): string {
  if (state.kind === "loading") return "Searching…";
  if (state.kind === "results")
    return state.total === 1
      ? "1 booking found"
      : `${state.total} bookings found`;
  if (state.kind === "empty") return "No bookings found";
  return "";
}

export function DeskFindScreen() {
  const { status, user } = useSession();
  const router = useRouter();
  const branch =
    user?.role === "branch_staff" ? sessionBranch(user.branch) : null;
  const [term, setTerm] = useState("");
  const [state, setState] = useState<FindState>({ kind: "idle" });
  const [opening, setOpening] = useState<string | null>(null);
  const [rowMessage, setRowMessage] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const reqRef = useRef(0);
  const lastTermRef = useRef("");
  const mountedRef = useRef(false);
  const focusIdRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      lastTermRef.current = "";
    };
  }, []);

  useEffect(() => {
    if (state.kind !== "results" || !focusIdRef.current) return;
    document.getElementById(`desk-open-${focusIdRef.current}`)?.focus();
    focusIdRef.current = null;
  }, [state]);

  async function run(q: string, offset: number) {
    if (!branch) return;
    const id = ++reqRef.current;
    const previous =
      offset > 0 && state.kind === "results"
        ? { items: state.items, total: state.total }
        : { items: [], total: 0 };
    setRowMessage(null);
    setState({ kind: "loading", more: offset > 0, ...previous });
    try {
      const result = await api.searchBranchBookings(branch, {
        q,
        limit: PAGE_SIZE,
        offset,
      });
      if (id !== reqRef.current || !mountedRef.current) return;
      const items = [...previous.items, ...result.items];
      if (items.length === 0) {
        setState({ kind: "empty" });
        return;
      }
      if (offset > 0 && result.items.length > 0)
        focusIdRef.current = result.items[0].id;
      setState({
        kind: "results",
        items,
        total: result.total,
        nextOffset: offset + PAGE_SIZE,
      });
    } catch (error) {
      if (id !== reqRef.current || !mountedRef.current) return;
      setState({ kind: "problem", ...searchProblemText(error) });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = checkTerm(term);
    if (!checked.ok) {
      reqRef.current += 1;
      setState({ kind: "tooShort", message: checked.message });
      inputRef.current?.focus();
      return;
    }
    lastTermRef.current = checked.term;
    void run(checked.term, 0);
  }

  async function open(row: DeskBooking) {
    setOpening(row.id);
    setRowMessage(null);
    try {
      const list = await api.findRental(row.id);
      if (!mountedRef.current) return;
      const target = hopTarget(list.items?.[0]);
      if ("href" in target) {
        router.push(target.href);
        return;
      }
      setRowMessage({ id: row.id, text: target.message });
    } catch (error) {
      if (!mountedRef.current) return;
      setRowMessage({ id: row.id, text: searchProblemText(error).title });
    }
    setOpening(null);
  }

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
  if (status === "authenticated" && !branch)
    return (
      <ProblemNotice title="Your staff account has no assigned branch.">
        <p>Ask your manager to update your staff account.</p>
      </ProblemNotice>
    );

  const items =
    state.kind === "results" || state.kind === "loading" ? state.items : [];
  const total =
    state.kind === "results" || state.kind === "loading" ? state.total : 0;
  const canShowMore =
    state.kind === "results" &&
    items.length < total &&
    state.nextOffset <= MAX_OFFSET;
  const tooShort = state.kind === "tooShort";

  return (
    <section className="desk-page" aria-labelledby="desk-find-title">
      <div className="desk-page-heading">
        <div>
          <h1 id="desk-find-title">Find a booking</h1>
          <p>Search {branch} bookings by reference, plate or customer name.</p>
          <p id="desk-find-hint">
            Older customers may only be found by reference or plate.
          </p>
        </div>
      </div>
      <form
        role="search"
        aria-label="Find a booking"
        noValidate
        onSubmit={onSubmit}
      >
        <div className="desk-search-row">
          <div className="desk-field">
            <label htmlFor="desk-find-q">Reference, plate or name</label>
            <input
              ref={inputRef}
              id="desk-find-q"
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              aria-invalid={tooShort ? true : undefined}
              aria-describedby="desk-find-hint desk-find-error"
            />
          </div>
          <button type="submit" className="desk-button is-primary">
            Search
          </button>
        </div>
        <p id="desk-find-error" className="desk-empty">
          {tooShort ? state.message : null}
        </p>
      </form>
      <p role="status" aria-live="polite" className="sr-only">
        {liveText(state)}
      </p>
      {state.kind === "problem" && (
        <ProblemNotice title={state.title}>
          <p>{state.detail}</p>
        </ProblemNotice>
      )}
      {state.kind === "empty" && (
        <p className="desk-empty">
          No bookings match. Check the reference or plate, or try part of the
          name.
        </p>
      )}
      {items.length > 0 && (
        <div
          className="desk-table-wrap"
          role="region"
          tabIndex={0}
          aria-label="Booking results"
        >
          <table className="desk-table">
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Customer</th>
                <th scope="col">Vehicle</th>
                <th scope="col">Dates</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td>{row.reference}</td>
                  <td>{row.customer_name ?? "Name unavailable"}</td>
                  <td>
                    <strong>{row.plate}</strong>
                    <span className="desk-cell-secondary">
                      {row.vehicle_class.replaceAll("_", " ")}
                    </span>
                  </td>
                  <td>
                    {dateLabel(row.start_at)} to {dateLabel(row.end_at)}
                    <span className="desk-cell-secondary">
                      {row.pickup_branch} to {row.return_branch}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`desk-status is-${row.status.toLowerCase()}`}
                    >
                      {row.status.replaceAll("_", " ")}
                    </span>
                  </td>
                  <td>
                    <button
                      id={`desk-open-${row.id}`}
                      type="button"
                      className="desk-button is-secondary"
                      aria-label={`Open booking ${row.reference}`}
                      disabled={opening === row.id}
                      onClick={() => void open(row)}
                    >
                      {opening === row.id ? "Opening…" : "Open"}
                    </button>
                    {rowMessage?.id === row.id && (
                      <span className="desk-cell-secondary" role="status">
                        {rowMessage.text}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canShowMore && (
        <button
          type="button"
          className="desk-button is-secondary"
          onClick={() => void run(lastTermRef.current, state.nextOffset)}
        >
          Show more
        </button>
      )}
    </section>
  );
}
