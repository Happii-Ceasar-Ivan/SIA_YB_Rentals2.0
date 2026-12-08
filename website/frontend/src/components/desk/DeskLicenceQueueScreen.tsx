"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiProblem, type Licence, type LicenceQueueItem } from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { commonNotice } from "@/components/you/problem-text";
import { sessionBranch } from "./session-branch";
import "./desk.css";

type QueueState =
  | { kind: "loading" }
  | { kind: "ready"; items: LicenceQueueItem[]; total: number }
  | { kind: "error"; message: string };
type DetailState =
  | { kind: "closed" }
  | { kind: "loading"; id: string }
  | { kind: "ready"; licence: Licence }
  | { kind: "error"; id: string; message: string };

function dateLabel(value: string | undefined, includeTime = false): string {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    ...(includeTime ? { timeStyle: "short" as const } : {}),
    timeZone: "Asia/Manila",
  }).format(date);
}

function accessMessage(error: unknown): string {
  if (error instanceof ApiProblem && error.status === 403)
    return "This licence isn't available to your account.";
  if (error instanceof ApiProblem && error.status === 404)
    return "This licence is no longer available. Refresh the queue.";
  return commonNotice(error)?.detail ?? "Try again in a moment.";
}

export function DeskLicenceQueueScreen() {
  const { status, user } = useSession();
  const [queue, setQueue] = useState<QueueState>({ kind: "loading" });
  const [detail, setDetail] = useState<DetailState>({ kind: "closed" });
  const [attempt, setAttempt] = useState(0);
  const [busyAction, setBusyAction] = useState<"VERIFIED" | "REJECTED" | null>(
    null,
  );
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const detailRegionRef = useRef<HTMLDivElement>(null);
  const branch =
    user?.role === "branch_staff" ? sessionBranch(user.branch) : null;

  const load = useCallback(
    async (nextOffset = 0) => {
      if (
        status !== "authenticated" ||
        user?.role !== "branch_staff" ||
        !branch
      )
        return;
      const append = nextOffset > 0;
      if (!append) setQueue({ kind: "loading" });
      setErrorText(null);
      try {
        const page = await api.licences({
          status: "PENDING",
          branch,
          limit: 50,
          offset: nextOffset,
        });
        setQueue((current) => {
          const items =
            append && current.kind === "ready"
              ? [...current.items, ...page.items]
              : page.items;
          return { kind: "ready", items, total: page.total };
        });
      } catch (error) {
        setQueue((current) =>
          append && current.kind === "ready"
            ? current
            : { kind: "error", message: accessMessage(error) },
        );
      }
    },
    [branch, status, user?.role],
  );

  useEffect(() => {
    if (status === "authenticated" && user?.role === "branch_staff")
      void load();
  }, [attempt, load, status, user?.role]);

  useEffect(() => {
    if (detail.kind === "closed") return;
    const region = detailRegionRef.current;
    if (!region) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    region.scrollIntoView?.({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
    if (detail.kind === "ready")
      region.querySelector("h2")?.focus({ preventScroll: true });
  }, [detail]);

  async function open(item: LicenceQueueItem) {
    setDetail({ kind: "loading", id: item.id });
    setErrorText(null);
    setBusyAction(null);
    setRejecting(false);
    setReason("");
    try {
      const licence = await api.getLicence(item.id);
      setDetail({ kind: "ready", licence });
    } catch (error) {
      setDetail({ kind: "error", id: item.id, message: accessMessage(error) });
    }
  }

  async function decide(decision: "VERIFIED" | "REJECTED") {
    if (detail.kind !== "ready" || busyAction) return;
    if (decision === "REJECTED" && reason.trim().length < 3) {
      setErrorText(
        "Give a reason of at least 3 characters to reject this licence.",
      );
      return;
    }
    setBusyAction(decision);
    setErrorText(null);
    try {
      await api.verifyLicence(detail.licence.id, {
        decision,
        ...(decision === "REJECTED" ? { reason: reason.trim() } : {}),
      });
      setDetail({ kind: "closed" });
      setBusyAction(null);
      setRejecting(false);
      setReason("");
      await load();
    } catch (error) {
      if (error instanceof ApiProblem && error.status === 409)
        setErrorText(
          "This licence has already been decided. Refresh the queue.",
        );
      else setErrorText(accessMessage(error));
      setBusyAction(null);
    }
  }

  if (status === "unknown")
    return (
      <div className="desk-skeleton" role="status">
        Checking staff access…
      </div>
    );
  if (status === "authenticated" && user?.role !== "branch_staff")
    return (
      <ProblemNotice title="This queue is for branch staff.">
        <p>Sign in with a branch staff account to review licences.</p>
      </ProblemNotice>
    );
  if (status === "authenticated" && user?.role === "branch_staff" && !branch)
    return (
      <ProblemNotice title="Your staff account has no assigned branch.">
        <p>Ask your manager to update your staff account.</p>
      </ProblemNotice>
    );

  const selected = detail.kind === "ready" ? detail.licence : null;
  const canDecide = selected?.status === "PENDING";
  return (
    <section className="desk-page" aria-labelledby="desk-licence-title">
      <div className="desk-page-heading">
        <div>
          <h1 id="desk-licence-title">Licence queue</h1>
          <p>Pending licences for {branch}, plus shared submissions.</p>
        </div>
        <button
          className="desk-button is-secondary"
          type="button"
          onClick={() => {
            setDetail({ kind: "closed" });
            setAttempt((value) => value + 1);
          }}
        >
          Refresh queue
        </button>
      </div>
      {errorText && (
        <ProblemNotice title="The licence action needs attention.">
          <p>{errorText}</p>
        </ProblemNotice>
      )}
      <div ref={detailRegionRef} className="desk-detail-region">
        {detail.kind === "loading" && (
          <div className="desk-skeleton" role="status" aria-busy="true">
            Opening licence details…
          </div>
        )}
        {detail.kind === "error" && (
          <ProblemNotice title="We couldn't open this licence.">
            <p>{detail.message}</p>
            <button
              className="desk-button is-secondary"
              type="button"
              onClick={() => setDetail({ kind: "closed" })}
            >
              Close details
            </button>
          </ProblemNotice>
        )}
        {selected && (
          <section
            className="desk-section"
            aria-labelledby="desk-licence-detail-title"
          >
            <div className="desk-section-heading">
              <h2 id="desk-licence-detail-title" tabIndex={-1}>
                Licence details
              </h2>
              <button
                type="button"
                className="desk-row-action"
                onClick={() => {
                  setDetail({ kind: "closed" });
                  setErrorText(null);
                }}
              >
                Close
              </button>
            </div>
            <dl className="desk-detail-list">
              <div>
                <dt>Licence number</dt>
                <dd className="desk-numeric" translate="no">
                  {selected.number ?? `Ending ${selected.number_last4}`}
                </dd>
              </div>
              <div>
                <dt>Expiry</dt>
                <dd>{dateLabel(selected.expiry)}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <span
                    className={`desk-status is-${selected.status.toLowerCase()}`}
                  >
                    {selected.status}
                  </span>
                </dd>
              </div>
              <div>
                <dt>Submitted</dt>
                <dd>{dateLabel(selected.created_at, true)}</dd>
              </div>
            </dl>
            {selected.image_url ? (
              <p className="desk-image-link">
                <a href={selected.image_url} target="_blank" rel="noreferrer">
                  Open licence photo (temporary link)
                </a>
              </p>
            ) : (
              <p className="desk-muted">
                The licence photo is not available for this record.
              </p>
            )}
            {canDecide && (
              <div className="desk-review-actions">
                {rejecting && (
                  <div className="desk-field">
                    <label htmlFor="licence-rejection-reason">
                      Reason for rejection
                    </label>
                    <textarea
                      id="licence-rejection-reason"
                      name="reason"
                      minLength={3}
                      maxLength={300}
                      rows={3}
                      value={reason}
                      aria-describedby="licence-rejection-hint"
                      onChange={(event) => setReason(event.target.value)}
                    />
                    <span id="licence-rejection-hint" className="desk-muted">
                      Give a clear reason the customer can act on.
                    </span>
                  </div>
                )}
                <div className="desk-actions">
                  <button
                    className="desk-button is-primary"
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void decide("VERIFIED")}
                  >
                    {busyAction === "VERIFIED" ? "Saving…" : "Verify licence"}
                  </button>
                  {rejecting ? (
                    <button
                      className="desk-button is-secondary"
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => void decide("REJECTED")}
                    >
                      {busyAction === "REJECTED"
                        ? "Saving…"
                        : "Confirm rejection"}
                    </button>
                  ) : (
                    <button
                      className="desk-button is-secondary"
                      type="button"
                      onClick={() => {
                        setRejecting(true);
                        setErrorText(null);
                      }}
                    >
                      Reject licence
                    </button>
                  )}
                </div>
              </div>
            )}
            {selected.status !== "PENDING" && (
              <p className="desk-muted">
                This licence has already been reviewed.
              </p>
            )}
          </section>
        )}
      </div>
      {queue.kind === "loading" ? (
        <div className="desk-skeleton" role="status" aria-busy="true">
          Loading licence queue…
        </div>
      ) : queue.kind === "error" ? (
        <ProblemNotice title="We couldn't load the licence queue.">
          <p>{queue.message}</p>
          <button
            className="desk-button is-secondary"
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </ProblemNotice>
      ) : queue.items.length === 0 ? (
        <div className="desk-section">
          <h2>No pending licences</h2>
          <p className="desk-empty">
            There are no pending licences for your branch or the shared queue.
          </p>
        </div>
      ) : (
        <section
          className="desk-section"
          aria-labelledby="desk-queue-list-title"
        >
          <div className="desk-section-heading">
            <h2 id="desk-queue-list-title">Waiting for review</h2>
            <span className="desk-section-count">{queue.total}</span>
          </div>
          <div
            className="desk-table-wrap"
            tabIndex={0}
            aria-label="Pending licences"
          >
            <table className="desk-table">
              <caption className="sr-only">
                Pending licence submissions for your branch and the shared queue
              </caption>
              <thead>
                <tr>
                  <th scope="col">Customer</th>
                  <th scope="col">Licence number</th>
                  <th scope="col">Expiry</th>
                  <th scope="col">Submitted</th>
                  <th scope="col">Queue</th>
                  <th scope="col">
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {queue.items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.customer_name ?? "Name unavailable"}</td>
                    <td className="desk-numeric" translate="no">
                      {item.number_masked}
                    </td>
                    <td>{dateLabel(item.expiry)}</td>
                    <td>{dateLabel(item.submitted_at, true)}</td>
                    <td>{item.branch ?? "Shared"}</td>
                    <td>
                      <button
                        type="button"
                        className="desk-row-action"
                        onClick={() => void open(item)}
                      >
                        Review licence
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {queue.items.length < queue.total && (
            <button
              className="desk-button is-secondary"
              type="button"
              onClick={() => void load(queue.items.length)}
            >
              Load more licences
            </button>
          )}
        </section>
      )}
    </section>
  );
}
