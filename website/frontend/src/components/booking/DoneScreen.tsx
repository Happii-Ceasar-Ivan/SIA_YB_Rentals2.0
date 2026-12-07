"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useLit } from "@/components/policy/useLit";
import { formatPeso } from "@/components/site/format";
import { LitNumeral } from "@/components/site/LitNumeral";
import { PayFrame, PaySkeleton, TripPanel } from "./PayParts";
import { ProblemNotice } from "./ProblemNotice";
import { classifyPay } from "./pay-view";
import { searchAgainHref } from "./payment-outcome";
import { loginHref, retryWait } from "./vehicle-query";
import {
  useReservationSnapshot,
  type SnapshotOptions,
} from "./useReservationSnapshot";

/**
 * Step "Pay", last screen: /book/done/[id]. Shows only what the server says. It does not
 * poll (that is /booking/payment-return): a booking that is not CONFIRMED yet says
 * "still confirming" and links back to the pay page. `options` is for tests.
 */
export function DoneScreen({
  id,
  options,
}: {
  id: string;
  options?: SnapshotOptions;
}) {
  const router = useRouter();
  const { state, reload } = useReservationSnapshot(id, options);
  const lit = useLit(state.kind === "ready");

  const donePath = `/book/done/${id}`;
  const signIn = state.kind === "signIn";
  useEffect(() => {
    if (signIn) router.replace(loginHref(donePath));
  }, [signIn, router, donePath]);

  switch (state.kind) {
    case "loading":
      return (
        <PayFrame title="Your booking">
          <PaySkeleton />
        </PayFrame>
      );
    case "signIn":
      return (
        <PayFrame title="Sign in to continue">
          <div className="pr-panel" role="status">
            <p>
              <strong>Sign in to see your booking.</strong> Nothing is lost: the
              server keeps it.
            </p>
            <div className="pr-actions">
              <Link className="pr-primary" href={loginHref(donePath)}>
                Sign in
              </Link>
            </div>
          </div>
        </PayFrame>
      );
    case "notFound":
      return (
        <PayFrame title="Booking not found">
          <div className="pr-panel" role="status">
            <p>
              <strong>We couldn&apos;t find this booking.</strong> The link may
              be incomplete or belong to another account.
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
    case "offline":
    case "rateLimited":
    case "error": {
      const title =
        state.kind === "offline"
          ? "You're offline, or we can't reach the server."
          : state.kind === "rateLimited"
            ? "Too many tries in a short time."
            : "We couldn't load your booking.";
      const detail =
        state.kind === "offline"
          ? "Check your connection, then try again."
          : state.kind === "rateLimited"
            ? `Try again ${retryWait(state.retryAfterSeconds)}.`
            : "Try again in a moment. If it keeps happening, call the branch.";
      return (
        <PayFrame title="Your booking">
          <ProblemNotice title={title}>
            <p>{detail}</p>
            <button
              type="button"
              className="pr-secondary"
              onClick={() => reload(false)}
            >
              Try again
            </button>
          </ProblemNotice>
        </PayFrame>
      );
    }
    case "ready": {
      const { reservation, invoice } = state.snapshot;
      // No clock here: a pending booking is "still confirming" whatever the hold time.
      const o = classifyPay(state.snapshot, 0);
      if (o.kind === "confirmed") {
        // The paid total is billing's, from the invoice (the reservation's own amount otherwise).
        const total = invoice?.amount ?? reservation.amount;
        return (
          <PayFrame title="Booked" done>
            <div className="py-grid">
              <div className="py-paid on-dark" role="status">
                <p className="py-paid-label">
                  Payment confirmed. Booking confirmed.
                </p>
                <p className="py-amount">
                  <span className="py-cur">{invoice?.currency ?? "PHP"}</span>
                  <LitNumeral text={formatPeso(total)} lit={lit} />
                </p>
                <p className="py-fine">Paid</p>
              </div>
              <TripPanel reservation={reservation} showRef />
              <div className="pr-actions">
                <Link className="pr-primary" href="/account/bookings">
                  My bookings
                </Link>
                <Link className="pr-secondary" href="/search">
                  Search for another car
                </Link>
              </div>
            </div>
          </PayFrame>
        );
      }
      if (o.kind === "pay" || o.kind === "paidConfirming") {
        const paid = o.kind === "paidConfirming";
        return (
          <PayFrame title={paid ? "Still confirming" : "Not paid yet"}>
            <div className="pr-panel" role="status">
              <p>
                {paid ? (
                  <>
                    <strong>We&apos;re still confirming this booking.</strong>{" "}
                    We have your payment. You&apos;ll get an email when the
                    booking is confirmed.
                  </>
                ) : (
                  <>
                    <strong>This booking is not paid yet.</strong> Pay to
                    confirm it.
                  </>
                )}
              </p>
              <div className="pr-actions">
                <Link
                  className="pr-primary"
                  href={`/book/pay/${reservation.id}`}
                >
                  Go to payment
                </Link>
              </div>
            </div>
          </PayFrame>
        );
      }
      return (
        <PayFrame
          title={o.kind === "refunded" ? "Refunded" : "Booking not active"}
        >
          <div className="pr-panel" role="status">
            <p>
              <strong>
                {o.kind === "refunded"
                  ? "This booking's payment was refunded."
                  : "This booking was cancelled or its hold ended."}
              </strong>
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
    }
  }
}
