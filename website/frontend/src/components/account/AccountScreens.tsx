"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type Invoice,
  type Me,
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
import { Field } from "@/components/you/Field";
import { PrivacyActions } from "./PrivacyActions";
import { DateTimePicker } from "@/components/search/DateTimePicker";
import { earliestPickup } from "@/components/search/datetime";
import {
  checkLicenceFile,
  uploadLicenceImage,
} from "@/components/you/licence-upload";
import "./account.css";

type ReservationGroup = "upcoming" | "active" | "past";

const GROUPS: { key: ReservationGroup; label: string; empty: string }[] = [
  { key: "active", label: "Active", empty: "No active bookings." },
  { key: "upcoming", label: "Upcoming", empty: "No upcoming bookings." },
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
        <nav className="ac-nav" aria-label="Customer account">
          <Link href="/account">Profile</Link>
          <Link href="/account/bookings">My bookings</Link>
        </nav>
      </header>
      {children}
    </section>
  );
}

type ProfileState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; me: Me };

export function AccountProfileScreen() {
  const router = useRouter();
  const { status, user, signOut } = useSession();
  const [state, setState] = useState<ProfileState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  useEffect(() => {
    if (status !== "authenticated" || user?.role !== "customer") return;
    let live = true;
    api.me().then(
      (me) => {
        if (live) setState({ kind: "ready", me });
      },
      (error) => {
        if (live) setState({ kind: "error", error });
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, status, user?.role]);
  async function logOut() {
    setSigningOut(true);
    setSignOutError(false);
    try {
      await signOut();
      router.replace("/login");
    } catch {
      setSignOutError(true);
    } finally {
      setSigningOut(false);
    }
  }
  return (
    <AccountFrame title="Your account">
      {status === "unknown" && (
        <div className="ac-loading">
          <p role="status">Checking your sign-in</p>
        </div>
      )}
      {status === "anonymous" && <SignInPrompt next="/account" />}
      {status === "authenticated" && user?.role !== "customer" && (
        <p className="ac-message">This page is for customer accounts.</p>
      )}
      {status === "authenticated" &&
        user?.role === "customer" &&
        state.kind === "loading" && (
          <div className="ac-loading" aria-busy="true">
            <p role="status">Loading your account</p>
            <span />
          </div>
        )}
      {status === "authenticated" &&
        user?.role === "customer" &&
        state.kind === "error" && (
          <ErrorState
            error={state.error}
            retry={() => {
              setState({ kind: "loading" });
              setAttempt((x) => x + 1);
            }}
            detail="Try again in a moment."
          />
        )}
      {status === "authenticated" &&
        user?.role === "customer" &&
        state.kind === "ready" && (
          <div className="ac-profile">
            <section aria-labelledby="ac-profile-heading">
              <h2 id="ac-profile-heading">Profile</h2>
              <dl>
                <div>
                  <dt>Name</dt>
                  <dd>{state.me.name || "Not provided"}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd>{state.me.email}</dd>
                </div>
                <div>
                  <dt>Mobile</dt>
                  <dd>{state.me.mobile || "Not provided"}</dd>
                </div>
                <div>
                  <dt>Address</dt>
                  <dd>{state.me.address || "Not provided"}</dd>
                </div>
              </dl>
            </section>
            <section aria-labelledby="ac-licence-heading">
              <h2 id="ac-licence-heading">Driver’s licence</h2>
              <p className="ac-licence-status">
                Status: {state.me.licence?.status ?? "Not uploaded"}
              </p>
              {state.me.licence?.expiry && (
                <p>Expiry: {state.me.licence.expiry}</p>
              )}
              {state.me.licence?.status === "REJECTED" &&
                state.me.licence.reason && (
                  <p>Reason: {state.me.licence.reason}</p>
                )}
              <Link className="ac-secondary" href="/account/licence">
                Upload or update licence
              </Link>
            </section>
            <PrivacyActions />
            <section className="ac-account-actions">
              <h2>Sign out</h2>
              <button
                className="ac-secondary"
                type="button"
                disabled={signingOut}
                onClick={() => void logOut()}
              >
                {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </section>
          </div>
        )}
      {signOutError && (
        <ProblemNotice title="We couldn't confirm sign-out.">
          <p>
            Your session was cleared on this device. Try again to end the server
            session.
          </p>
          <button
            className="ac-secondary"
            type="button"
            disabled={signingOut}
            onClick={() => void logOut()}
          >
            {signingOut ? "Signing out…" : "Try sign-out again"}
          </button>
        </ProblemNotice>
      )}
    </AccountFrame>
  );
}

type LicenceFormErrors = { file?: string; number?: string; expiry?: string };
export function LicenceAccountScreen() {
  const { status, user } = useSession();
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [number, setNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [errors, setErrors] = useState<LicenceFormErrors>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [uploadError, setUploadError] = useState(
    "Check your connection and try again. Your licence details were not saved.",
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (status !== "authenticated" || user?.role !== "customer") return;
    let live = true;
    api.me().then(
      (value) => {
        if (live) {
          setMe(value);
          setLoadError(false);
        }
      },
      () => {
        if (live) setLoadError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, status, user?.role]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: LicenceFormErrors = {};
    if (!file) nextErrors.file = "Choose a photo of the front of your licence.";
    else {
      const invalid = checkLicenceFile(file);
      if (invalid) nextErrors.file = invalid;
    }
    if (number.trim().length < 5)
      nextErrors.number = "Enter the licence number as printed on the card.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry))
      nextErrors.expiry = "Enter the expiry date shown on your licence.";
    setErrors(nextErrors);
    setNotice(null);
    setFailed(false);
    setUploadError(
      "Check your connection and try again. Your licence details were not saved.",
    );
    if (Object.keys(nextErrors).length || !file) return;
    setBusy(true);
    try {
      const image_key = await uploadLicenceImage(file);
      await api.submitLicence({ number: number.trim(), expiry, image_key });
      setFile(null);
      setNumber("");
      setExpiry("");
      setNotice("Licence uploaded. It is pending review.");
      setAttempt((x) => x + 1);
    } catch (error) {
      if (error instanceof ApiNetworkError)
        setUploadError(
          "Check your connection and try again. Your licence details were not saved.",
        );
      else if (error instanceof ApiProblem && error.status === 413)
        setUploadError("That image is too large. Choose an image up to 5 MB.");
      else if (error instanceof ApiProblem && [400, 422].includes(error.status))
        setUploadError(
          "The server could not accept those licence details or that image. Check the number, expiry date and image, then try again.",
        );
      else if (error instanceof ApiProblem && error.status === 429)
        setUploadError(
          "Too many upload attempts. Wait a moment, then try again.",
        );
      else
        setUploadError(
          "We couldn't save the licence. Check the details and try again.",
        );
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccountFrame title="Your driver’s licence">
      <Link className="ac-back" href="/account">
        Back to your account
      </Link>
      {status === "unknown" && <p role="status">Checking your sign-in</p>}
      {status === "anonymous" && <SignInPrompt next="/account/licence" />}
      {status === "authenticated" && user?.role !== "customer" && (
        <p className="ac-message">Licence upload is for customer accounts.</p>
      )}
      {status === "authenticated" && user?.role === "customer" && loadError && (
        <ProblemNotice title="We couldn't load your licence status.">
          <p>Try again in a moment.</p>
          <button
            className="ac-secondary"
            type="button"
            onClick={() => {
              setLoadError(false);
              setAttempt((x) => x + 1);
            }}
          >
            Try again
          </button>
        </ProblemNotice>
      )}
      {status === "authenticated" && user?.role === "customer" && me && (
        <div className="ac-profile">
          <section>
            <h2>Current licence</h2>
            <p>Status: {me.licence?.status ?? "Not uploaded"}</p>
            {me.licence?.expiry && <p>Expiry: {me.licence.expiry}</p>}
            {me.licence?.status === "REJECTED" && me.licence.reason && (
              <p>Reason: {me.licence.reason}</p>
            )}
          </section>
          <form className="ac-licence-form" onSubmit={submit}>
            <h2>
              {me.licence ? "Upload a replacement" : "Upload your licence"}
            </h2>
            {notice && <p role="status">{notice}</p>}
            {failed && (
              <ProblemNotice title="We couldn't upload your licence.">
                <p>{uploadError}</p>
              </ProblemNotice>
            )}
            <div className="yu-field">
              <label htmlFor="ac-licence-file">
                Photo of the licence front
              </label>
              <input
                id="ac-licence-file"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)}
                aria-invalid={errors.file ? true : undefined}
                aria-describedby={
                  errors.file ? "ac-licence-file-err" : undefined
                }
              />
              {errors.file && (
                <span id="ac-licence-file-err" className="yu-field-error">
                  {errors.file}
                </span>
              )}
              <span className="yu-hint">JPEG, PNG or WebP; up to 5 MB.</span>
            </div>
            <Field
              label="Licence number"
              autoComplete="off"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              error={errors.number}
            />
            <DateTimePicker
              id="ac-licence-expiry"
              name="expiry"
              mode="date"
              label="Expiry date"
              value={expiry}
              onChange={setExpiry}
              invalid={!!errors.expiry}
              error={errors.expiry}
            />
            <button className="ac-primary" type="submit" disabled={busy}>
              {busy ? "Uploading…" : "Upload licence"}
            </button>
          </form>
        </div>
      )}
    </AccountFrame>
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
  const trackedReservationId = useRef(id);
  const [updatedBookingId, setUpdatedBookingId] = useState<string | null>(null);
  const [payingInvoice, setPayingInvoice] = useState<string | null>(null);
  const [payFailure, setPayFailure] = useState<{
    invoiceId: string;
    failure: PaymentFailure;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [newEnd, setNewEnd] = useState("");
  const [extendError, setExtendError] = useState("");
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

    if (trackedReservationId.current !== id) {
      lastStatus.current = null;
      trackedReservationId.current = id;
    }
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
  const cancelBooking = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const result = await api.cancelReservation(id);
      setActionNotice(
        `Booking cancelled. Cancellation fee: PHP ${formatPeso(result.cancellation_fee)} (${result.cancellation_fee_status}).`,
      );
      retry();
    } catch (error) {
      setActionError(
        error instanceof ApiProblem && error.status === 409
          ? "This booking can no longer be cancelled."
          : "We couldn't cancel this booking. Try again in a moment.",
      );
    } finally {
      setActionBusy(false);
    }
  };
  const extendBooking = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (actionBusy) return;
    if (!newEnd) {
      setExtendError("Choose the new return date and time.");
      return;
    }
    setExtendError("");
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      // Preserve the time the customer selected in their local timezone.
      // Availability and any charge are decided and returned by the server.
      const result = await api.extendReservation(id, {
        new_end: new Date(newEnd).toISOString(),
      });
      setActionNotice(
        `Booking extended. New end: ${timeLabel(result.end)}. Extension charge: PHP ${formatPeso(result.extension_charge)} (${result.extension_charge_status}).`,
      );
      setNewEnd("");
      retry();
    } catch (error) {
      setActionError(
        error instanceof ApiProblem && error.status === 409
          ? "The vehicle is not available for that extension, or this booking can no longer be extended."
          : error instanceof ApiProblem && error.status === 422
            ? "Choose an end time after the current return time."
            : "We couldn't extend this booking. Try again in a moment.",
      );
    } finally {
      setActionBusy(false);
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
          {actionNotice && (
            <p className="ac-action-notice" role="status">
              {actionNotice}
            </p>
          )}
          {actionError && (
            <ProblemNotice title="Booking update not completed.">
              <p>{actionError}</p>
            </ProblemNotice>
          )}
          {(["PENDING_PAYMENT", "CONFIRMED"] as const).includes(
            currentDetail.snapshot.reservation.status as
              "PENDING_PAYMENT" | "CONFIRMED",
          ) && (
            <section
              className="ac-booking-actions"
              aria-label="Booking actions"
            >
              <h2>Booking actions</h2>
              <p>The server confirms the cancellation and any fee.</p>
              {confirmCancel ? (
                <>
                  <p role="alert">
                    Cancel this booking? This action cannot be undone.
                  </p>
                  <button
                    className="ac-secondary"
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void cancelBooking()}
                  >
                    {actionBusy ? "Working…" : "Confirm cancellation"}
                  </button>
                  <button
                    className="ac-secondary"
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setConfirmCancel(false)}
                  >
                    Keep booking
                  </button>
                </>
              ) : (
                <button
                  className="ac-secondary"
                  type="button"
                  disabled={actionBusy}
                  onClick={() => setConfirmCancel(true)}
                >
                  Cancel booking
                </button>
              )}
            </section>
          )}
          {(["CONFIRMED", "ACTIVE"] as const).includes(
            currentDetail.snapshot.reservation.status as "CONFIRMED" | "ACTIVE",
          ) && (
            <form className="ac-booking-actions" onSubmit={extendBooking}>
              <h2>Extend your booking</h2>
              <p>
                The server checks availability and returns any extension charge.
              </p>
              <DateTimePicker
                id="ac-extend-end"
                name="new_end"
                label="New return date and time"
                value={newEnd}
                onChange={(v) => {
                  setNewEnd(v);
                  setExtendError("");
                }}
                invalid={!!extendError}
                error={extendError}
                getMin={() => earliestPickup()}
              />
              <button
                className="ac-secondary"
                type="submit"
                disabled={actionBusy}
              >
                {actionBusy ? "Working…" : "Request extension"}
              </button>
            </form>
          )}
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
