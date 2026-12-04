import type { Metadata } from "next";
import Link from "next/link";
import { PolicyHead } from "@/components/policy/PolicyHead";
import "@/components/policy/policy.css";

export const metadata: Metadata = {
  title: "Rental terms",
  description:
    "Short rental terms for YB Rental: licence, booking and payment, pickup, late returns, damage and cancellation. Sample terms for a student project.",
};

export default function TermsPage() {
  return (
    <div className="policy-wrap policy-end">
      <PolicyHead
        title="Rental terms"
        lead="Sample terms for a student project, not a real contract."
        updated={{ iso: "2026-12-05", text: "5 December 2026" }}
      />

      <section
        id="who-can-rent"
        className="policy-section"
        aria-labelledby="who-can-rent-h"
      >
        <h2 id="who-can-rent-h">Who can rent</h2>
        <p>
          You need a valid driver’s licence. A branch agent verifies it before
          the car is released to you.
        </p>
      </section>

      <section
        id="booking-and-payment"
        className="policy-section"
        aria-labelledby="booking-and-payment-h"
      >
        <h2 id="booking-and-payment-h">Booking and payment</h2>
        <p>
          The server works out your quote and shows it before you pay. You pay
          with GCash or a card through the online checkout. A booking is
          confirmed only after the payment is confirmed. An unpaid booking is
          held for a short time and then released. See{" "}
          <Link href="/rates#daily-rates">the rates</Link>.
        </p>
      </section>

      <section
        id="pickup"
        className="policy-section"
        aria-labelledby="pickup-h"
      >
        <h2 id="pickup-h">Pickup</h2>
        <p>
          The booking must be paid and your licence verified. Condition photos
          of the car are taken at the desk.
        </p>
      </section>

      <section
        id="returning"
        className="policy-section"
        aria-labelledby="returning-h"
      >
        <h2 id="returning-h">Returning the car</h2>
        <p>
          Bring the car back on time. Each started hour late costs the class’s
          hourly rate and is added to your invoice at return. See the{" "}
          <Link href="/rates#late-returns">late return ladder</Link>.
        </p>
      </section>

      <section
        id="other-branch"
        className="policy-section"
        aria-labelledby="other-branch-h"
      >
        <h2 id="other-branch-h">Returning to another branch</h2>
        <p>
          You can return the car to a different branch. This adds a drop-off
          fee. See <Link href="/rates#drop-off">drop-off</Link>.
        </p>
      </section>

      <section
        id="damage"
        className="policy-section"
        aria-labelledby="damage-h"
      >
        <h2 id="damage-h">Damage</h2>
        <p>
          Report any damage when you return the car. The desk records it with
          photos.
        </p>
      </section>

      <section
        id="cancellation"
        className="policy-section"
        aria-labelledby="cancellation-h"
      >
        <h2 id="cancellation-h">Cancellation</h2>
        <p>
          You can cancel a booking before pickup. Any cancellation fee or refund
          is shown before you confirm the cancellation.
        </p>
      </section>

      <section
        id="about-these-terms"
        className="policy-section"
        aria-labelledby="about-these-terms-h"
      >
        <h2 id="about-these-terms-h">About these terms</h2>
        <p>
          These are sample terms for a student project, not a real contract. How
          we handle your data is in the{" "}
          <Link href="/privacy">privacy notice</Link>.
        </p>
      </section>
    </div>
  );
}
