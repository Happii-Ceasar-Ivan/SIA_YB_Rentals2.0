"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/api";
import { startPayment, type PaymentDeps, type PaymentFailure } from "./payment";
import { classifyPay, type PayOutcome } from "./pay-view";
import {
  useReservationSnapshot,
  type SnapshotOptions,
  type SnapshotState,
} from "./useReservationSnapshot";

// The /book/pay/[id] state machine. Everything comes from the URL and the server; the only
// local input is the browser clock, compared with the server's hold_expires_at to hide Pay
// (the server still refuses an expired hold with 409 VOID). When the clock says the hold
// ended, the server is asked again a few times, because the customer may have paid in time
// or the server may say something different.

export interface PayPageOptions extends SnapshotOptions {
  client?: Pick<ApiClient, "reservation" | "invoice" | "checkout">;
  now?: () => number;
  /** How often the countdown redraws. */
  tickMs?: number;
  /** Delays (ms) after the hold ends at which the server is asked again. */
  expiryReadsMs?: readonly number[];
  navigate?: PaymentDeps["navigate"];
}

export interface PayPage {
  state: SnapshotState;
  outcome: PayOutcome | null;
  nowMs: number;
  retry: () => void;
  pay: () => Promise<void>;
  paying: boolean;
  payFailure: PaymentFailure | null;
}

export function usePayPage(
  id: string,
  {
    client,
    sessionStatus,
    now = Date.now,
    tickMs = 1000,
    expiryReadsMs = [0, 3000, 8000],
    navigate,
  }: PayPageOptions = {},
): PayPage {
  const { state, reload } = useReservationSnapshot(id, {
    client,
    sessionStatus,
  });
  const [nowMs, setNowMs] = useState(now);
  const [paying, setPaying] = useState(false);
  const [payFailure, setPayFailure] = useState<PaymentFailure | null>(null);
  // Fixed once per mount so the effect below does not restart on every render.
  const reads = useRef(expiryReadsMs);

  const snapshot = state.kind === "ready" ? state.snapshot : null;
  const outcome = snapshot ? classifyPay(snapshot, nowMs) : null;

  // Tick only while there is a countdown to draw.
  const counting = outcome?.kind === "pay" && outcome.holdExpiresMs !== null;
  useEffect(() => {
    if (!counting) return;
    const t = setInterval(() => setNowMs(now()), tickMs);
    return () => clearInterval(t);
  }, [counting, now, tickMs]);

  // The browser clock says the hold ended but the server still says PENDING_PAYMENT.
  const endedLocally =
    snapshot?.reservation.status === "PENDING_PAYMENT" &&
    outcome?.kind === "holdEnded";
  useEffect(() => {
    if (!endedLocally) return;
    const timers = reads.current.map((ms) =>
      setTimeout(() => reload(true), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [endedLocally, reload]);

  const invoiceId = snapshot?.invoice?.invoice_id;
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
      reload(true);
  }, [invoiceId, paying, client, navigate, reload]);

  return {
    state,
    outcome,
    nowMs,
    retry: () => reload(false),
    pay,
    paying,
    payFailure,
  };
}
