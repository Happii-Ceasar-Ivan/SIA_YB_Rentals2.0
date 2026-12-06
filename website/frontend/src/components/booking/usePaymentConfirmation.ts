"use client";

import { useCallback, useEffect, useState } from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type ApiClient,
  type SessionStatus,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import {
  classify,
  matches,
  pollOutcome,
  type Outcome,
  type PollResult,
  type ReturnQuery,
  type Snapshot,
} from "./payment-outcome";
import { startPayment, type PaymentDeps, type PaymentFailure } from "./payment";

/** NFR-PERF-003: a payment is confirmed within 60 s. After that: "still confirming". */
export const CONFIRM_BUDGET_MS = 60_000;

export type PaymentView =
  /** The URL is missing ids or has malformed ones. */
  | { kind: "invalid" }
  /** Waiting for the session or the server. `snapshot` is the last answer, if any. */
  | { kind: "checking"; snapshot: Snapshot | null }
  /** 60 s passed and the server has not decided. Never an error claim. */
  | {
      kind: "slow";
      waitingFor: "confirmation" | "refund";
      snapshot: Snapshot | null;
    }
  | { kind: "signIn" }
  | { kind: "offline" }
  /** 404/403, or the two ids do not belong together. */
  | { kind: "notFound" }
  | { kind: "error" }
  | (Exclude<Outcome, { kind: "waiting" }> & { snapshot: Snapshot });

export interface PaymentConfirmation {
  view: PaymentView;
  /** Starts a fresh 60 s of checking (slow state). */
  keepWaiting: () => void;
  /** One check now (slow state). */
  checkAgain: () => void;
  /** After offline or an error: check again with a fresh budget. */
  retry: () => void;
  /** "Pay again" for notCompleted with canRetry. */
  pay: () => Promise<void>;
  paying: boolean;
  payFailure: PaymentFailure | null;
}

export interface PaymentConfirmationOptions {
  client?: Pick<ApiClient, "reservation" | "invoice" | "checkout">;
  /** Tests: skip the real session. */
  sessionStatus?: SessionStatus;
  budgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  navigate?: PaymentDeps["navigate"];
}

class Mismatch extends Error {}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function toView(r: PollResult): PaymentView | null {
  switch (r.type) {
    case "cancelled":
      return null;
    case "settled": {
      // `waiting` never settles (pollOutcome keeps checking), so this cast is safe.
      const o = r.outcome as Exclude<Outcome, { kind: "waiting" }>;
      return { ...o, snapshot: r.snapshot };
    }
    case "timeout": {
      const o = r.last?.outcome;
      return {
        kind: "slow",
        waitingFor: o?.kind === "waiting" ? o.for : "confirmation",
        snapshot: r.last?.snapshot ?? null,
      };
    }
    case "error": {
      const e = r.error;
      if (e instanceof SessionExpiredError) return { kind: "signIn" };
      if (e instanceof ApiNetworkError) return { kind: "offline" };
      if (e instanceof Mismatch) return { kind: "notFound" };
      if (e instanceof ApiProblem) {
        if (e.status === 401) return { kind: "signIn" };
        if (e.status === 404 || e.status === 403) return { kind: "notFound" };
      }
      return { kind: "error" };
    }
  }
}

/**
 * The /booking/payment-return state machine. All state comes from the URL and the
 * server, so a refresh lands in the same place. `status=success` in the URL proves
 * nothing: this polls GET /reservations/{id} and GET /invoices/{id} (500 ms growing to
 * 3 s) until the server decides, for up to 60 s.
 */
export function usePaymentConfirmation(
  query: ReturnQuery | null,
  {
    client = api,
    sessionStatus,
    budgetMs = CONFIRM_BUDGET_MS,
    sleep = realSleep,
    now = Date.now,
    navigate,
  }: PaymentConfirmationOptions = {},
): PaymentConfirmation {
  const session = useSession();
  const status = sessionStatus ?? session.status;

  const [run, setRun] = useState({ n: 0, budget: budgetMs });
  const [result, setResult] = useState<{ n: number; view: PaymentView } | null>(
    null,
  );
  const [progress, setProgress] = useState<{
    n: number;
    snapshot: Snapshot;
  } | null>(null);
  const [paying, setPaying] = useState(false);
  const [payFailure, setPayFailure] = useState<PaymentFailure | null>(null);

  const invoiceId = query?.invoiceId;
  const reservationId = query?.reservationId;
  const gateway = query?.status;

  useEffect(() => {
    if (!invoiceId || !reservationId || !gateway) return;
    if (status !== "authenticated") return;
    let cancelled = false;
    const n = run.n;
    const q = { invoiceId, reservationId, status: gateway };
    pollOutcome({
      load: async () => {
        const [reservation, invoice] = await Promise.all([
          client.reservation(reservationId),
          client.invoice(invoiceId),
        ]);
        const s = { reservation, invoice };
        if (!matches(s, q)) throw new Mismatch();
        return s;
      },
      decide: (s) => classify(s, gateway, now()),
      budgetMs: run.budget,
      sleep,
      now,
      isCancelled: () => cancelled,
      onSnapshot: (snapshot) => {
        if (!cancelled) setProgress({ n, snapshot });
      },
    }).then((r) => {
      const view = toView(r);
      if (!cancelled && view) setResult({ n, view });
    });
    return () => {
      cancelled = true;
    };
  }, [invoiceId, reservationId, gateway, status, run, client, sleep, now]);

  let view: PaymentView;
  if (!query) view = { kind: "invalid" };
  else if (status === "anonymous") view = { kind: "signIn" };
  else if (result?.n === run.n) view = result.view;
  else
    view = {
      kind: "checking",
      snapshot: progress?.n === run.n ? progress.snapshot : null,
    };

  const restart = useCallback(
    (budget: number) => setRun((r) => ({ n: r.n + 1, budget })),
    [],
  );
  const keepWaiting = useCallback(() => restart(budgetMs), [restart, budgetMs]);
  const checkAgain = useCallback(() => restart(0), [restart]);

  const pay = useCallback(async () => {
    if (!invoiceId || paying) return;
    setPaying(true);
    setPayFailure(null);
    const res = await startPayment(invoiceId, { client, navigate });
    if (res.kind === "redirecting") return; // the page is leaving: stay busy
    setPaying(false);
    setPayFailure(res);
    // The invoice changed under us (paid, voided, refunded): show what the server says now.
    if (
      res.kind === "invoicePaid" ||
      res.kind === "invoiceVoid" ||
      res.kind === "invoiceRefunded"
    )
      restart(budgetMs);
  }, [invoiceId, paying, client, navigate, restart, budgetMs]);

  return {
    view,
    keepWaiting,
    checkAgain,
    retry: keepWaiting,
    pay,
    paying,
    payFailure,
  };
}
