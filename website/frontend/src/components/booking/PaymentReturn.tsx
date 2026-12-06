"use client";

import Link from "next/link";
import type { Refund } from "@/api";
import { formatPeso } from "@/components/site/format";
import { BookingSteps } from "./BookingSteps";
import { ProblemNotice } from "./ProblemNotice";
import { paymentFailureText } from "./payment";
import {
  formatManilaTime,
  searchAgainHref,
  type ReturnQuery,
} from "./payment-outcome";
import {
  usePaymentConfirmation,
  type PaymentConfirmationOptions,
} from "./usePaymentConfirmation";
import "./booking.css";
import "./payment.css";

const peso = (n: number) => `PHP ${formatPeso(n)}`;

function returnPath(q: ReturnQuery): string {
  const sp = new URLSearchParams({
    invoice: q.invoiceId,
    reservation: q.reservationId,
    status: q.status,
  });
  return `/booking/payment-return?${sp.toString()}`;
}

/** Each refund row as the server sent it (never summed here). */
function RefundAmounts({ refunds }: { refunds: Refund[] }) {
  return (
    <>
      {refunds.map((r, i) => (
        <span key={r.id}>
          {i > 0 && " and "}
          <strong className="pr-money">{peso(r.amount)}</strong>
        </span>
      ))}
    </>
  );
}

/**
 * /booking/payment-return: where the gateway sends the customer back. Step "Pay".
 * Shows only what the server says (see usePaymentConfirmation). `options` is for tests.
 */
export function PaymentReturn({
  query,
  options,
}: {
  query: ReturnQuery | null;
  options?: PaymentConfirmationOptions;
}) {
  const c = usePaymentConfirmation(query, options);
  const v = c.view;

  let heading = "Payment";
  let body: React.ReactNode;

  switch (v.kind) {
    case "invalid":
    case "notFound":
      heading = "Payment not found";
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>We couldn&apos;t find this payment.</strong> The link may be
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
      );
      break;

    case "checking":
      heading = "Checking your payment";
      body = (
        <div className="pr-panel" aria-busy="true">
          <p role="status" className="pr-checking">
            <span className="pr-spinner" aria-hidden="true" />
            Checking with our server that the payment arrived. This usually
            takes a few seconds.
          </p>
          <p className="pr-note">
            Please keep this page open. Your booking is only confirmed once we
            say so here.
          </p>
        </div>
      );
      break;

    case "slow":
      heading = "Still confirming";
      body = (
        <div className="pr-panel" role="status">
          {v.waitingFor === "refund" ? (
            <p>
              <strong>Your hold ended around the time you paid.</strong> If the
              payment went through, it is refunded automatically. We&apos;ll
              email you either way.
            </p>
          ) : (
            <p>
              <strong>We&apos;re still confirming your payment.</strong> The
              payment provider has not told us yet. You&apos;ll get an email
              when it&apos;s confirmed, and it will show in your bookings.
            </p>
          )}
          <div className="pr-actions">
            <button
              type="button"
              className="pr-secondary"
              onClick={c.keepWaiting}
            >
              Keep waiting
            </button>
            <button
              type="button"
              className="pr-secondary"
              onClick={c.checkAgain}
            >
              Check again
            </button>
            <Link className="pr-secondary" href="/account/bookings">
              My bookings
            </Link>
          </div>
        </div>
      );
      break;

    case "signIn":
      heading = "Sign in to continue";
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>Your session has ended.</strong> Sign in again to see this
            payment. Nothing is lost: the server keeps your booking.
          </p>
          <div className="pr-actions">
            <Link
              className="pr-primary"
              href={`/login?next=${encodeURIComponent(query ? returnPath(query) : "/account/bookings")}`}
            >
              Sign in
            </Link>
          </div>
        </div>
      );
      break;

    case "offline":
      body = (
        <ProblemNotice title="You're offline, or we can't reach the server.">
          <p>
            We could not check your payment. Nothing is paid twice by checking
            again.
          </p>
          <button type="button" className="pr-secondary" onClick={c.retry}>
            Try again
          </button>
        </ProblemNotice>
      );
      break;

    case "error":
      body = (
        <ProblemNotice title="We couldn't check your payment.">
          <p>Try again in a moment. If it keeps happening, call the branch.</p>
          <button type="button" className="pr-secondary" onClick={c.retry}>
            Try again
          </button>
        </ProblemNotice>
      );
      break;

    case "confirmed":
      heading = "Booked";
      body = (
        <div className="pr-panel pr-done" role="status">
          <p>
            <strong>Payment confirmed. Your booking is confirmed.</strong>
          </p>
          <p>
            Paid:{" "}
            <strong className="pr-money">
              {peso(v.snapshot.invoice.amount)}
            </strong>
          </p>
          <div className="pr-actions">
            <Link
              className="pr-primary"
              href={`/book/done/${v.snapshot.reservation.id}`}
            >
              See your booking
            </Link>
          </div>
        </div>
      );
      break;

    case "notCompleted": {
      const until = formatManilaTime(v.holdExpiresAt);
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>Payment not completed.</strong> Nothing was charged.
          </p>
          {v.canRetry ? (
            <>
              <p>
                Your hold is kept{until ? ` until ${until}` : ""}. You can try
                paying again until then.
              </p>
              {c.payFailure && (
                <ProblemNotice title={paymentFailureText(c.payFailure).title}>
                  <p>{paymentFailureText(c.payFailure).detail}</p>
                </ProblemNotice>
              )}
              <div className="pr-actions">
                <button
                  type="button"
                  className="pr-primary"
                  onClick={() => void c.pay()}
                  aria-busy={c.paying || undefined}
                >
                  Pay {peso(v.snapshot.invoice.amount)}
                  {c.paying && (
                    <span className="pr-spinner" aria-hidden="true" />
                  )}
                </button>
              </div>
            </>
          ) : (
            <>
              <p>This booking can no longer be paid.</p>
              <div className="pr-actions">
                <Link
                  className="pr-secondary"
                  href={searchAgainHref(v.snapshot.reservation)}
                >
                  Search again with the same dates
                </Link>
              </div>
            </>
          )}
        </div>
      );
      break;
    }

    case "holdEnded": {
      const at = formatManilaTime(v.endedAt);
      heading = "Hold ended";
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>
              {at ? `Your hold ended at ${at}.` : "Your hold ended."} The car
              may still be free.
            </strong>{" "}
            Nothing was charged.
          </p>
          <div className="pr-actions">
            <Link
              className="pr-primary"
              href={searchAgainHref(v.snapshot.reservation)}
            >
              Search again
            </Link>
          </div>
        </div>
      );
      break;
    }

    case "lateRefund": {
      const done = v.refunds.every((r) => r.status === "REFUNDED");
      heading = "Hold ended";
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>Your hold expired before the payment arrived.</strong>{" "}
            {done ? "We have refunded " : "We are refunding "}
            <RefundAmounts refunds={v.refunds} />.
          </p>
          <p className="pr-note">
            The booking is cancelled. The car may still be free.
          </p>
          <div className="pr-actions">
            <Link
              className="pr-primary"
              href={searchAgainHref(v.snapshot.reservation)}
            >
              Search again
            </Link>
          </div>
        </div>
      );
      break;
    }

    case "refunded":
      heading = "Refunded";
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>This booking&apos;s payment was refunded.</strong>{" "}
            {v.refunds.length > 0 && (
              <>
                Refunded: <RefundAmounts refunds={v.refunds} />.
              </>
            )}
          </p>
          <div className="pr-actions">
            <Link className="pr-secondary" href="/account/bookings">
              My bookings
            </Link>
          </div>
        </div>
      );
      break;

    case "cancelled":
      heading = "Booking cancelled";
      body = (
        <div className="pr-panel" role="status">
          <p>
            <strong>
              This booking was cancelled, so it can&apos;t be paid.
            </strong>
          </p>
          <div className="pr-actions">
            <Link
              className="pr-secondary"
              href={searchAgainHref(v.snapshot.reservation)}
            >
              Search again with the same dates
            </Link>
          </div>
        </div>
      );
      break;
  }

  return (
    <div className="pr">
      <aside className="pr-steps">
        <BookingSteps current={v.kind === "confirmed" ? "done" : 4} />
      </aside>
      <div className="pr-body">
        <h1>{heading}</h1>
        {body}
      </div>
    </div>
  );
}
