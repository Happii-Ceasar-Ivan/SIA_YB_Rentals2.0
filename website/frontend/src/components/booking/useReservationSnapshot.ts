"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type ApiClient,
  type SessionStatus,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import type { PaySnapshot } from "./pay-view";

// Loads GET /reservations/{id} and then GET /invoices/{invoice_id}. The id comes from the
// URL and the invoice id from the reservation, so a refresh lands in the same place (no
// state outside the URL and the server). Shared by /book/pay/[id] and /book/done/[id].

export type SnapshotState =
  | { kind: "loading" }
  /** Not signed in, or the session ended: send the customer to sign in, then back. */
  | { kind: "signIn" }
  /** Bad id, 404, or 403 (not this customer's). */
  | { kind: "notFound" }
  | { kind: "offline" }
  | { kind: "rateLimited"; retryAfterSeconds?: number }
  | { kind: "error" }
  | { kind: "ready"; snapshot: PaySnapshot };

export interface SnapshotOptions {
  client?: Pick<ApiClient, "reservation" | "invoice">;
  /** Tests: skip the real session. */
  sessionStatus?: SessionStatus;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function failed(err: unknown): SnapshotState {
  if (err instanceof SessionExpiredError) return { kind: "signIn" };
  if (err instanceof ApiNetworkError) return { kind: "offline" };
  if (err instanceof ApiProblem) {
    if (err.status === 401) return { kind: "signIn" };
    if (err.status === 404 || err.status === 403) return { kind: "notFound" };
    if (err.status === 429)
      return { kind: "rateLimited", retryAfterSeconds: err.retryAfterSeconds };
  }
  return { kind: "error" };
}

export function useReservationSnapshot(
  id: string,
  { client = api, sessionStatus }: SnapshotOptions = {},
) {
  const session = useSession();
  const status = sessionStatus ?? session.status;
  const validId = UUID.test(id);

  const quiet = useRef(false);
  const [run, setRun] = useState(0);
  const [loaded, setLoaded] = useState<SnapshotState>({ kind: "loading" });

  useEffect(() => {
    if (!validId || status !== "authenticated") return;
    let cancelled = false;
    (async () => {
      try {
        const reservation = await client.reservation(id);
        const invoice = reservation.invoice_id
          ? await client.invoice(reservation.invoice_id)
          : null;
        if (!cancelled)
          setLoaded({ kind: "ready", snapshot: { reservation, invoice } });
      } catch (err) {
        // A quiet re-read (after the hold ends or a failed Pay) keeps what is on screen.
        if (!cancelled)
          setLoaded((prev) =>
            prev.kind === "ready" && quiet.current ? prev : failed(err),
          );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, validId, status, run, client]);

  let state: SnapshotState;
  if (!validId) state = { kind: "notFound" };
  else if (status === "anonymous") state = { kind: "signIn" };
  else if (status === "unknown") state = { kind: "loading" };
  else state = loaded;

  /** Read again. `quietly` keeps the current screen if the read fails. */
  const reload = useCallback((quietly = false) => {
    quiet.current = quietly;
    if (!quietly) setLoaded({ kind: "loading" });
    setRun((n) => n + 1);
  }, []);

  return { state, reload };
}
