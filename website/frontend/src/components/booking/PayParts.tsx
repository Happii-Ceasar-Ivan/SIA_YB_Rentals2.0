import type { ReactNode } from "react";
import type { Invoice, Reservation } from "@/api";
import { CLASS_NAME } from "@/components/home/classes";
import { Car } from "@/components/site/Car";
import { branchLabel } from "@/components/site/branch-labels";
import { formatPeso } from "@/components/site/format";
import { LitNumeral } from "@/components/site/LitNumeral";
import { BookingSteps } from "./BookingSteps";
import { formatManilaTime } from "./payment-outcome";
import { payLineLabel } from "./pay-view";
import "./booking.css";
import "./payment.css";
import "./pay.css";

/** Steps column + heading + body, same position as /booking/payment-return. */
export function PayFrame({
  title,
  done = false,
  children,
}: {
  title: string;
  done?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="pr">
      <aside className="pr-steps">
        <BookingSteps current={done ? "done" : 4} />
      </aside>
      <div className="pr-body">
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function PaySkeleton() {
  return (
    <div aria-busy="true" className="py-loading">
      <p role="status" className="bs-hidden">
        Loading your booking
      </p>
      <div className="py-skeleton" aria-hidden="true">
        <span className="py-bar" />
        <span className="py-bar" />
        <span className="py-bar" />
      </div>
    </div>
  );
}

/** The car, dates and branches, as the server has them. */
export function TripPanel({
  reservation: r,
  showRef = false,
}: {
  reservation: Reservation;
  showRef?: boolean;
}) {
  const cls = CLASS_NAME[r.vehicle_class];
  return (
    <section className="py-trip" aria-labelledby="py-trip-h">
      <h2 id="py-trip-h" className="bs-hidden">
        Your booking
      </h2>
      <Car vehicleClass={r.vehicle_class} tone="light" className="py-art" />
      <p className="py-class">{cls}</p>
      <dl className="py-facts">
        {showRef && (
          <div>
            <dt>Booking reference</dt>
            <dd className="py-ref">{r.id}</dd>
          </div>
        )}
        <div>
          <dt>Pick-up</dt>
          <dd>
            {branchLabel(r.branch)}
            <br />
            {formatManilaTime(r.start_at)}
          </dd>
        </div>
        <div>
          <dt>Return</dt>
          <dd>
            {branchLabel(r.return_branch)}
            <br />
            {formatManilaTime(r.end_at)}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** Invoice lines and the server's total. A null amount is "To be set" and is never summed. */
export function BillPanel({
  invoice,
  dropoffPending,
  lit,
  title = "Amount to pay",
  headingId = "py-bill-h",
}: {
  invoice: Invoice;
  dropoffPending: boolean;
  lit: boolean;
  title?: string;
  headingId?: string;
}) {
  return (
    <section className="py-bill on-dark" aria-labelledby={headingId}>
      <h2 id={headingId} className="py-h2">
        {title}
      </h2>
      <ul className="py-lines">
        {invoice.lines.map((line) => {
          const { label, note } = payLineLabel(line);
          return (
            <li key={line.id}>
              <span className="py-line-text">
                <span className="py-line-label">{label}</span>
                {note && <span className="py-line-note">{note}</span>}
              </span>
              {line.amount === null ? (
                <span className="py-tbd">To be set</span>
              ) : (
                <span className="py-amount">
                  <span className="py-cur">{invoice.currency}</span>
                  <LitNumeral
                    text={formatPeso(line.amount)}
                    lit={lit}
                    size="board"
                  />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="py-total">
        <span className="py-total-label">
          {dropoffPending ? "Total so far" : "Total"}
        </span>
        <span className="py-amount">
          <span className="py-cur">{invoice.currency}</span>
          <LitNumeral text={formatPeso(invoice.amount)} lit={lit} />
        </span>
      </p>
      {dropoffPending && (
        <p className="py-fine">
          The drop-off fee is not set yet. It is not in the total and is settled
          when you return the car.
        </p>
      )}
    </section>
  );
}
