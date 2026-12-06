"use client";

import { useEffect, useState } from "react";
import { loadMock } from "@/api";
import { formatPeso } from "@/components/site/format";
import "./payment.css";

// TEST ONLY, mock builds only (the route answers 404 when NEXT_PUBLIC_USE_MOCKS=false).
// Stands in for services/mock_gateway's checkout page: shows the amount billing stored,
// then Pay / Fail / Cancel redirect to /booking/payment-return exactly like the real
// gateway's 303 (?invoice&reservation&status=success|failed|cancelled). "Pay" first
// delivers the payment webhook to the mock backend. No card data is asked for.

type Session =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "ready"; invoiceId: string; reservationId: string; amount: number };

type Mock = Awaited<ReturnType<typeof loadMock>>;

export function MockGateway({ token }: { token: string }) {
  const [mock, setMock] = useState<Mock | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    loadMock().then((m) => live && setMock(m));
    return () => {
      live = false;
    };
  }, []);

  let session: Session = { kind: "loading" };
  if (mock) {
    const inv = mock.getMockState().invoices.get(token);
    session = inv
      ? {
          kind: "ready",
          invoiceId: inv.invoice_id,
          reservationId: inv.reservation_id,
          amount: inv.amount,
        }
      : { kind: "missing" };
  }

  function finish(status: "success" | "failed" | "cancelled") {
    if (!mock || session.kind !== "ready" || busy) return;
    setBusy(true);
    if (status === "success") mock.mockPayInvoice(session.invoiceId);
    const qs = new URLSearchParams({
      invoice: session.invoiceId,
      reservation: session.reservationId,
      status,
    });
    // A full page load on purpose: the real gateway's 303 lands on a fresh page, and the
    // return page must cope with that (session bootstrap, state from URL + server).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/booking/payment-return?${qs.toString()}`);
  }

  return (
    <div className="mg">
      <p className="mg-test">
        Test mode: mock payment gateway. No real money moves.
      </p>
      <main className="mg-main">
        {session.kind === "loading" && <p role="status">Loading checkout</p>}
        {session.kind === "missing" && (
          <>
            <h1>Checkout link expired or invalid</h1>
            <p>Go back to YB Rental and start the payment again.</p>
          </>
        )}
        {session.kind === "ready" && (
          <>
            <h1>YB Rental, booking payment</h1>
            <p className="mg-amount">PHP {formatPeso(session.amount)}</p>
            <div className="pr-actions">
              <button
                type="button"
                className="pr-primary"
                disabled={busy}
                onClick={() => finish("success")}
              >
                Pay (test)
              </button>
              <button
                type="button"
                className="pr-secondary"
                disabled={busy}
                onClick={() => finish("failed")}
              >
                Fail (test)
              </button>
              <button
                type="button"
                className="pr-secondary"
                disabled={busy}
                onClick={() => finish("cancelled")}
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
