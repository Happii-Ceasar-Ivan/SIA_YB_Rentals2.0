"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type Invoice,
  type Reservation,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import { BillPanel, TripPanel } from "@/components/booking/PayParts";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { formatPeso } from "@/components/site/format";
import { Car } from "@/components/site/Car";
import { branchLabel } from "@/components/site/branch-labels";
import { CLASS_NAME } from "@/components/home/classes";
import { useLit } from "@/components/policy/useLit";
import { formatManilaTime } from "@/components/booking/payment-outcome";
import {
  startPayment,
  paymentFailureText,
  type PaymentFailure,
} from "@/components/booking/payment";
import { loginHref, retryWait } from "@/components/booking/vehicle-query";
import "./account.css";

type ReservationGroup = "upcoming" | "active" | "past";

const GROUPS: { key: ReservationGroup; label: string; empty: string }[] = [
  { key: "upcoming", label: "Upcoming", empty: "No upcoming bookings." },
  { key: "active", label: "Active", empty: "No active bookings." },
  { key: "past", label: "Past", empty: "No past bookings." },
];

function groupOf(r: Reservation): ReservationGroup {
  if (r.status === "ACTIVE") return "active";
  if (r.status === "COMPLETED" || r.status === "CANCELLED") return "past";
  return "upcoming";
}

function statusLabel(status: Reservation["status"]): string {
  return status === "PENDING_PAYMENT"
    ? "Pending payment"
    : status === "CONFIRMED"
      ? "Confirmed"
      : status === "ACTIVE"
        ? "Active"
        : status === "COMPLETED"
          ? "Completed"
          : "Cancelled";
}

function invoiceStatusLabel(status: Invoice["status"]): string {
  return status === "PENDING"
    ? "Pending payment"
    : status === "PAID"
      ? "Paid"
      : status === "VOID"
        ? "Void"
        : "Refunded";
}

function timeLabel(value: string): string {
  return formatManilaTime(value) ?? "Date unavailable";
}

function AccountFrame({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="ac-page">
      <header className="ac-header">
        <h1>{title}</h1>
      </header>
      {children}
    </section>
  );
}

function BookingStatus({
  status,
  updated = false,
}: {
  status: Reservation["status"];
  updated?: boolean;
}) {
  return (
    <p
      className="ac-status"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {updated
        ? `Booking status updated: ${statusLabel(status)}.`
        : `Status: ${statusLabel(status)}.`}
    </p>
  );
}

function SignInPrompt({ next }: { next: string }) {
  return (
    <div className="ac-message">
      <p>Sign in to see your bookings.</p>
      <Link className="ac-primary" href={loginHref(next)}>
        Sign in
      </Link>
    </div>
  );
}

function ErrorState({
  error,
  retry,
  detail = "We couldn't load your bookings.",
}: {
  error: unknown;
  retry: () => void;
  detail?: string;
}) {
  if (error instanceof ApiProblem && error.status === 429) {
    return (
      <ProblemNotice title="Too many attempts.">
        <p>{retryWait(error.retryAfterSeconds)}</p>
        <button className="ac-secondary" type="button" onClick={retry}>
          Try again
        </button>
      </ProblemNotice>
    );
  }
  if (error instanceof ApiNetworkError) {
    return (
      <ProblemNotice title="You're offline, or we can't reach the server.">
        <p>Check your connection, then try again.</p>
        <button className="ac-secondary" type="button" onClick={retry}>
          Try again
        </button>
      </ProblemNotice>
    );
  }
  if (
    error instanceof SessionExpiredError ||
    (error instanceof ApiProblem && error.status === 401)
  ) {
    return (
      <ProblemNotice title="Your sign-in has expired.">
        <p>Sign in again to continue.</p>
        <Link className="ac-primary" href={loginHref(nextPath())}>
          Sign in
        </Link>
      </ProblemNotice>
    );
  }
  return (
    <ProblemNotice title="We couldn't load your bookings.">
      <p>{detail}</p>
      <button className="ac-secondary" type="button" onClick={retry}>
        Try again
      </button>
    </ProblemNotice>
  );
}

function nextPath(): string {
  if (typeof window === "undefined") return "/account/bookings";
  return `${window.location.pathname}${window.location.search}`;
}

function AccountAccess({ next }: { next: string }) {
  const { status, user } = useSession();
  if (status === "unknown") {
    return (
      <div className="ac-loading" aria-busy="true">
        <p role="status">Loading your bookings</p>
        <span aria-hidden="true" />
      </div>
    );
  }
  if (status === "anonymous") return <SignInPrompt next={next} />;
  if (user?.role !== "customer") {
    return <p className="ac-message">My bookings is for customer accounts.</p>;
  }
  return null;
}

export function BookingsScreen() {
  const { status, user } = useSession();
  const [items, setItems] = useState<Reservation[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (status !== "authenticated" || user?.role !== "customer") return;
    let live = true;
    api.myReservations().then(
      (result) => {
        if (!live) return;
        setItems(result.items);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!live) return;
        setError(reason);
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, status, user?.role]);

  const retry = () => {
    setLoading(true);
    setError(null);
    setAttempt((n) => n + 1);
  };
  const canLoad = status === "authenticated" && user?.role === "customer";
  const groups = GROUPS.map((group) => ({
    ...group,
    items: items
      .filter((r) => groupOf(r) === group.key)
      .sort((a, b) =>
        group.key === "past"
          ? Date.parse(b.start_at) - Date.parse(a.start_at)
          : Date.parse(a.start_at) - Date.parse(b.start_at),
      ),
  }));

  return (
    <AccountFrame title="My bookings">
      <AccountAccess next="/account/bookings" />
      {canLoad && loading && (
        <div className="ac-loading" aria-busy="true">
          <p role="status">Loading your bookings</p>
          <span aria-hidden="true" />
          <span aria-hidden="true" />
          <span aria-hidden="true" />
        </div>
      )}
      {canLoad && !loading && error !== null && (
        <ErrorState error={error} retry={retry} />
      )}
      {canLoad && !loading && !error && items.length === 0 && (
        <div className="ac-message">
          <p>You don&apos;t have any bookings yet.</p>
          <Link className="ac-primary" href="/search">
            Find a car
          </Link>
        </div>
      )}
      {canLoad && !loading && !error && items.length > 0 && (
        <div className="ac-groups">
          {groups.map((group) => (
            <section className="ac-group" key={group.key}>
              <h2>{group.label}</h2>
              {group.items.length === 0 ? (
                <p className="ac-empty">{group.empty}</p>
              ) : (
                <ul className="ac-list">
                  {group.items.map((reservation) => (
                    <li className="ac-row" key={reservation.id}>
                      <Car
                        vehicleClass={reservation.vehicle_class}
                        tone="light"
                        className="ac-car"
                      />
                      <div className="ac-row-main">
                        <h3>{CLASS_NAME[reservation.vehicle_class]}</h3>
                        <p>
                          {timeLabel(reservation.start_at)}{" "}
                          <span aria-hidden="true">to</span>{" "}
                          {timeLabel(reservation.end_at)}
                        </p>
                        <p className="ac-row-branch">
                          {branchLabel(reservation.branch)} pickup
                        </p>
                      </div>
                      <div className="ac-row-side">
                        <span
                          className={`ac-tag ac-tag-${reservation.status.toLowerCase()}`}
                        >
                          {statusLabel(reservation.status)}
                        </span>
                        <span className="ac-row-price">
                          PHP {formatPeso(reservation.amount)}
                        </span>
                        <Link
                          className="ac-row-link"
                          href={`/account/bookings/${reservation.id}`}
                        >
                          View booking
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </AccountFrame>
  );
}

type BookingSnapshot = {
  reservation: Reservation;
  invoice: Invoice | null;
  returnInvoice: Invoice | null;
};

function loadSnapshot(reservation: Reservation): Promise<BookingSnapshot> {
  const original = reservation.invoice_id
    ? api.invoice(reservation.invoice_id)
    : Promise.resolve(null);
  const returned =
    reservation.return_invoice_id &&
    reservation.return_invoice_id !== reservation.invoice_id
      ? api.invoice(reservation.return_invoice_id)
      : Promise.resolve(null);
  return Promise.all([original, returned]).then(([invoice, returnInvoice]) => ({
    reservation,
    invoice,
    returnInvoice,
  }));
}

type DetailState =
  | { kind: "loading"; id: string }
  | { kind: "notFound"; id: string }
  | { kind: "error"; id: string; error: unknown }
  | {
      kind: "ready";
      id: string;
      snapshot: BookingSnapshot;
      refreshError: boolean;
    };

function DetailInvoice({
  invoice,
  title,
  dropoffPending,
  lit,
  onPay,
  paying,
  payFailure,
}: {
  invoice: Invoice;
  title: string;
  dropoffPending: boolean;
  lit: boolean;
  onPay: () => void;
  paying: boolean;
  payFailure: PaymentFailure | null;
}) {
  return (
    <section
      className="ac-invoice"
      aria-labelledby={`ac-invoice-${invoice.invoice_id}`}
    >
      <header className="ac-invoice-head">
        <h3 id={`ac-invoice-${invoice.invoice_id}`}>{title}</h3>
        <span className={`ac-tag ac-tag-${invoice.status.toLowerCase()}`}>
          {invoiceStatusLabel(invoice.status)}
        </span>
      </header>
      <BillPanel
        invoice={invoice}
        dropoffPending={dropoffPending}
        lit={lit}
        title={invoice.status === "PENDING" ? "Amount to pay" : "Invoice total"}
        headingId={`ac-bill-${invoice.invoice_id}`}
      />
      {invoice.status === "PENDING" && (
        <div className="ac-invoice-actions">
          {payFailure && (
            <ProblemNotice title={paymentFailureText(payFailure).title}>
              <p>{paymentFailureText(payFailure).detail}</p>
            </ProblemNotice>
          )}
          <button
            className="ac-primary"
            type="button"
            onClick={onPay}
            disabled={paying}
            aria-busy={paying || undefined}
          >
            Pay invoice
          </button>
        </div>
      )}
      {invoice.refunds.length > 0 && (
        <ul className="ac-refunds" aria-label="Refunds">
          {invoice.refunds.map((refund) => (
            <li key={refund.id}>
              <span>
                {refund.status === "REFUNDED" ? "Refunded" : "Refund pending"}
              </span>
              <span>PHP {formatPeso(refund.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function BookingDetailScreen({ id }: { id: string }) {
  const { status, user } = useSession();
  const [detail, setDetail] = useState<DetailState>({ kind: "loading", id });
  const [attempt, setAttempt] = useState(0);
  const lastStatus = useRef<Reservation["status"] | null>(null);
  const [updatedBookingId, setUpdatedBookingId] = useState<string | null>(null);
  const [payingInvoice, setPayingInvoice] = useState<string | null>(null);
  const [payFailure, setPayFailure] = useState<{
    invoiceId: string;
    failure: PaymentFailure;
  } | null>(null);
  const currentDetail: DetailState =
    detail.id === id ? detail : { kind: "loading", id };
  const lit = useLit(currentDetail.kind === "ready");
  const canLoad = status === "authenticated" && user?.role === "customer";

  useEffect(() => {
    if (!canLoad) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    let hadSnapshot = false;

    const load = async () => {
      try {
        const reservation = await api.reservation(id);
        const snapshot = await loadSnapshot(reservation);
        if (!live) return;
        if (
          lastStatus.current !== null &&
          lastStatus.current !== reservation.status
        ) {
          setUpdatedBookingId(id);
        }
        lastStatus.current = reservation.status;
        hadSnapshot = true;
        setDetail({ kind: "ready", id, snapshot, refreshError: false });
        if (reservation.status === "PENDING_PAYMENT") {
          timer = setTimeout(load, delay);
          delay = Math.min(Math.round(delay * 1.5), 5000);
        }
      } catch (error) {
        if (!live) return;
        if (
          error instanceof ApiProblem &&
          (error.status === 403 || error.status === 404)
        ) {
          setDetail({ kind: "notFound", id });
          return;
        }
        if (hadSnapshot) {
          setDetail((current) =>
            current.kind === "ready"
              ? { ...current, refreshError: true }
              : current,
          );
          timer = setTimeout(load, 3000);
        } else if (
          error instanceof ApiProblem &&
          (error.status === 403 || error.status === 404)
        ) {
          setDetail({ kind: "notFound", id });
        } else {
          setDetail({ kind: "error", id, error });
        }
      }
    };

    lastStatus.current = null;
    void load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [attempt, canLoad, id]);

  const retry = () => {
    setDetail({ kind: "loading", id });
    setAttempt((n) => n + 1);
  };
  const next = `/account/bookings/${encodeURIComponent(id)}`;
  const payInvoice = async (invoiceId: string) => {
    if (payingInvoice) return;
    setPayingInvoice(invoiceId);
    setPayFailure(null);
    const result = await startPayment(invoiceId);
    if (result.kind === "redirecting") return;
    setPayingInvoice(null);
    setPayFailure({ invoiceId, failure: result });
    if (
      ["invoicePaid", "invoiceVoid", "invoiceRefunded"].includes(result.kind)
    ) {
      retry();
    }
  };

  return (
    <AccountFrame title="Booking details">
      <Link className="ac-back" href="/account/bookings">
        Back to my bookings
      </Link>
      <AccountAccess next={next} />
      {canLoad && currentDetail.kind === "loading" && (
        <div className="ac-loading" aria-busy="true">
          <p role="status">Loading booking details</p>
          <span aria-hidden="true" />
          <span aria-hidden="true" />
        </div>
      )}
      {canLoad && currentDetail.kind === "notFound" && (
        <div className="ac-message">
          <h2>Booking not found</h2>
          <p>We couldn&apos;t find this booking.</p>
          <Link className="ac-primary" href="/account/bookings">
            My bookings
          </Link>
        </div>
      )}
      {canLoad && currentDetail.kind === "error" && (
        <ErrorState
          error={currentDetail.error}
          retry={retry}
          detail="Try again in a moment."
        />
      )}
      {canLoad && currentDetail.kind === "ready" && (
        <div className="ac-detail">
          <div className="ac-detail-status">
            <BookingStatus
              status={currentDetail.snapshot.reservation.status}
              updated={updatedBookingId === id}
            />
            {currentDetail.refreshError && (
              <p className="ac-refresh-note" role="status">
                We couldn&apos;t refresh just now. We&apos;ll keep checking.
              </p>
            )}
          </div>
          <TripPanel reservation={currentDetail.snapshot.reservation} showRef />
          {currentDetail.snapshot.invoice && (
            <DetailInvoice
              invoice={currentDetail.snapshot.invoice}
              title="Booking invoice"
              dropoffPending={
                currentDetail.snapshot.reservation.dropoff_fee_pending
              }
              lit={lit}
              onPay={() =>
                void payInvoice(currentDetail.snapshot.invoice!.invoice_id)
              }
              paying={
                payingInvoice === currentDetail.snapshot.invoice.invoice_id
              }
              payFailure={
                payFailure?.invoiceId ===
                currentDetail.snapshot.invoice.invoice_id
                  ? payFailure.failure
                  : null
              }
            />
          )}
          {currentDetail.snapshot.returnInvoice && (
            <DetailInvoice
              invoice={currentDetail.snapshot.returnInvoice}
              title="Return invoice"
              dropoffPending={
                currentDetail.snapshot.reservation.dropoff_fee_pending
              }
              lit={lit}
              onPay={() =>
                void payInvoice(
                  currentDetail.snapshot.returnInvoice!.invoice_id,
                )
              }
              paying={
                payingInvoice ===
                currentDetail.snapshot.returnInvoice.invoice_id
              }
              payFailure={
                payFailure?.invoiceId ===
                currentDetail.snapshot.returnInvoice.invoice_id
                  ? payFailure.failure
                  : null
              }
            />
          )}
          {!currentDetail.snapshot.invoice &&
            !currentDetail.snapshot.returnInvoice && (
              <p className="ac-message">
                Invoice details aren&apos;t available yet.
              </p>
            )}
        </div>
      )}
    </AccountFrame>
  );
}
