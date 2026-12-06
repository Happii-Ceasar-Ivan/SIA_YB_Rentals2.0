"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Invoice, Reservation } from "@/api";
import { useLit } from "@/components/policy/useLit";
import { formatPeso } from "@/components/site/format";
import { BillPanel, PayFrame, PaySkeleton, TripPanel } from "./PayParts";
import { ProblemNotice } from "./ProblemNotice";
import {
  announceBucket,
  announcement,
  formatClock,
  secondsLeft,
} from "./pay-view";
import { paymentFailureText, type PaymentFailure } from "./payment";
import { formatManilaTime, searchAgainHref } from "./payment-outcome";
import { loginHref, retryWait } from "./vehicle-query";
import { usePayPage, type PayPageOptions } from "./usePayPage";

/** "Your hold ended at 10:15 am, 6 Dec 2026. The car may still be free." */
function HoldEnded({
  reservation,
  endedAt,
  invoice,
}: {
  reservation: Reservation;
  endedAt: string | null;
  invoice: Invoice | null;
}) {
  const at = formatManilaTime(endedAt);
  const refunds = invoice?.refunds ?? [];
  return (
    <div className="pr-panel" role="status">
      <p>
        <strong>
          {at ? `Your hold ended at ${at}.` : "Your hold ended."} The car may
          still be free.
        </strong>
      </p>
      {refunds.length > 0 ? (
        <p className="pr-note">
          A payment reached us after the hold ended. It is refunded
          automatically: PHP{" "}
          {refunds.map((x, i) => (
            <span key={x.id}>
              {i > 0 && " and PHP "}
              <strong className="pr-money">{formatPeso(x.amount)}</strong>
            </span>
          ))}
          .
        </p>
      ) : (
        <p className="pr-note">Nothing was charged.</p>
      )}
      <div className="pr-actions">
        <Link className="pr-primary" href={searchAgainHref(reservation)}>
          Search again with the same dates
        </Link>
      </div>
    </div>
  );
}

/** The countdown. The clock is silent to screen readers; a separate status speaks at thresholds. */
function Hold({
  holdExpiresMs,
  holdExpiresAt,
  nowMs,
}: {
  holdExpiresMs: number;
  holdExpiresAt: string;
  nowMs: number;
}) {
  const left = secondsLeft(holdExpiresMs, nowMs);
  const bucket = announceBucket(left);
  // Announce the opening message once, then only when a threshold is crossed.
  const [opening] = useState(left);
  const spoken = announcement(bucket, opening);
  const until = formatManilaTime(holdExpiresAt);
  return (
    <section className="py-hold on-dark" aria-label="Hold time">
      <span className="py-clock" aria-hidden="true">
        {formatClock(left)}
      </span>
      <p>
        <strong>Your car is held for you.</strong> Pay before the hold ends
        {until ? ` at ${until}` : ""}, or it is released.
      </p>
      <span role="status" className="bs-hidden">
        {spoken}
      </span>
    </section>
  );
}

function failureNotice(f: PaymentFailure) {
  const t = paymentFailureText(f);
  return (
    <ProblemNotice title={t.title}>
      <p>{t.detail}</p>
    </ProblemNotice>
  );
}

/** Step "Pay": /book/pay/[id]. `options` is for tests. */
export function PayScreen({
  id,
  options,
}: {
  id: string;
  options?: PayPageOptions;
}) {
  const router = useRouter();
  const p = usePayPage(id, options);
  const { state, outcome } = p;
  const lit = useLit(state.kind === "ready");

  const payPath = `/book/pay/${id}`;
  const signIn = state.kind === "signIn";
  useEffect(() => {
    if (signIn) router.replace(loginHref(payPath));
  }, [signIn, router, payPath]);

  if (state.kind === "loading") {
    return (
      <PayFrame title="Pay for your booking">
        <PaySkeleton />
      </PayFrame>
    );
  }
  if (state.kind === "signIn") {
    return (
      <PayFrame title="Sign in to continue">
        <div className="pr-panel" role="status">
          <p>
            <strong>Sign in to pay for your booking.</strong> Your car stays
            held until the hold ends.
          </p>
          <div className="pr-actions">
            <Link className="pr-primary" href={loginHref(payPath)}>
              Sign in
            </Link>
          </div>
        </div>
      </PayFrame>
    );
  }
  if (state.kind === "notFound") {
    return (
      <PayFrame title="Booking not found">
        <div className="pr-panel" role="status">
          <p>
            <strong>We couldn&apos;t find this booking.</strong> The link may be
            incomplete or belong to another account.
          </p>
          <div className="pr-actions">
            <Link className="pr-secondary" href="/account/bookings">
              My bookings
            </Link>
            <Link className="pr-secondary" href="/search">
              Search for a car
            </Link>
          </div>
        </div>
      </PayFrame>
    );
  }
  if (
    state.kind === "offline" ||
    state.kind === "rateLimited" ||
    state.kind === "error"
  ) {
    const title =
      state.kind === "offline"
        ? "You're offline, or we can't reach the server."
        : state.kind === "rateLimited"
          ? "Too many tries in a short time."
          : "We couldn't load your booking.";
    const detail =
      state.kind === "offline"
        ? "Nothing was charged. Check your connection, then try again."
        : state.kind === "rateLimited"
          ? `Nothing was charged. Try again ${retryWait(state.retryAfterSeconds)}.`
          : "Nothing was charged. Try again in a moment. If it keeps happening, call the branch.";
    return (
      <PayFrame title="Pay for your booking">
        <ProblemNotice title={title}>
          <p>{detail}</p>
          <button type="button" className="pr-secondary" onClick={p.retry}>
            Try again
          </button>
        </ProblemNotice>
      </PayFrame>
    );
  }

  const { reservation, invoice } = state.snapshot;
  const o = outcome!;

  switch (o.kind) {
    case "confirmed":
    case "paidConfirming":
      return (
        <PayFrame
          title={o.kind === "confirmed" ? "Already paid" : "Payment received"}
        >
          <div className="pr-panel pr-done" role="status">
            <p>
              <strong>
                {o.kind === "confirmed"
                  ? "This booking is paid and confirmed."
                  : "We have your payment and are confirming the booking."}
              </strong>
            </p>
            <div className="pr-actions">
              <Link
                className="pr-primary"
                href={`/book/done/${reservation.id}`}
              >
                See your booking
              </Link>
            </div>
          </div>
        </PayFrame>
      );
    case "holdEnded":
      return (
        <PayFrame title="Hold ended">
          <HoldEnded
            reservation={reservation}
            endedAt={o.endedAt}
            invoice={invoice}
          />
        </PayFrame>
      );
    case "refunded":
      return (
        <PayFrame title="Refunded">
          <div className="pr-panel" role="status">
            <p>
              <strong>This booking&apos;s payment was refunded</strong>, so it
              can&apos;t be paid again.
            </p>
            <div className="pr-actions">
              <Link className="pr-secondary" href="/account/bookings">
                My bookings
              </Link>
            </div>
          </div>
        </PayFrame>
      );
    case "cancelled":
      return (
        <PayFrame title="Booking cancelled">
          <div className="pr-panel" role="status">
            <p>
              <strong>
                This booking was cancelled, so it can&apos;t be paid.
              </strong>{" "}
              Nothing was charged.
            </p>
            <div className="pr-actions">
              <Link
                className="pr-secondary"
                href={searchAgainHref(reservation)}
              >
                Search again with the same dates
              </Link>
            </div>
          </div>
        </PayFrame>
      );
    case "pay": {
      // classifyPay returns "pay" only with an invoice.
      const inv = invoice!;
      return (
        <PayFrame title="Pay for your booking">
          <div className="py-grid">
            <TripPanel reservation={reservation} />
            <BillPanel
              invoice={inv}
              dropoffPending={reservation.dropoff_fee_pending}
              lit={lit}
            />
            {o.holdExpiresMs !== null && reservation.hold_expires_at && (
              <Hold
                holdExpiresMs={o.holdExpiresMs}
                holdExpiresAt={reservation.hold_expires_at}
                nowMs={p.nowMs}
              />
            )}
            {p.payFailure && p.payFailure.kind === "signIn" && (
              <ProblemNotice title={paymentFailureText(p.payFailure).title}>
                <p>{paymentFailureText(p.payFailure).detail}</p>
                <Link className="pr-secondary" href={loginHref(payPath)}>
                  Sign in
                </Link>
              </ProblemNotice>
            )}
            {p.payFailure &&
              p.payFailure.kind !== "signIn" &&
              failureNotice(p.payFailure)}
            <div className="pr-actions">
              <button
                type="button"
                className="pr-primary"
                onClick={() => void p.pay()}
                aria-busy={p.paying || undefined}
              >
                Pay PHP {formatPeso(inv.amount)}
                {p.paying && <span className="pr-spinner" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </PayFrame>
      );
    }
  }
}
