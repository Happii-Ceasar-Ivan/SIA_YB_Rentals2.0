import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, type LegalSection } from "@/components/policy/LegalPage";

export const metadata: Metadata = {
  title: "Rental terms",
  description:
    "Short rental terms for YB Rental: licence, booking and payment, pickup, late returns, damage and cancellation. Sample terms for a student project.",
};

const GLANCE = [
  "These are sample terms for a student project, not a real contract.",
  "You need a valid driver’s licence, verified before the car is released.",
  "A booking is confirmed only after the payment is confirmed.",
  "Each started hour late costs the class’s hourly rate.",
  "Returning to another branch adds a drop-off fee.",
  "You can cancel before pickup. Any fee or refund is shown first.",
];

const SECTIONS: LegalSection[] = [
  {
    id: "who-can-rent",
    title: "Who can rent",
    body: (
      <p>
        You need a valid driver’s licence. A branch agent verifies it before the
        car is released to you.
      </p>
    ),
  },
  {
    id: "booking-and-payment",
    title: "Booking and payment",
    body: (
      <p>
        The server works out your quote and shows it before you pay. You pay
        with GCash or a card through the online checkout. A booking is confirmed
        only after the payment is confirmed. An unpaid booking is held for a
        short time and then released. See{" "}
        <Link href="/rates#daily-rates">the rates</Link>.
      </p>
    ),
  },
  {
    id: "pickup",
    title: "Pickup",
    body: (
      <p>
        The booking must be paid and your licence verified. Condition photos of
        the car are taken at the desk.
      </p>
    ),
  },
  {
    id: "returning",
    title: "Returning the car",
    body: (
      <p>
        Bring the car back on time. Each started hour late costs the class’s
        hourly rate and is added to your invoice at return. See the{" "}
        <Link href="/rates#late-returns">late return ladder</Link>.
      </p>
    ),
  },
  {
    id: "other-branch",
    title: "Returning to another branch",
    body: (
      <p>
        You can return the car to a different branch. This adds a drop-off fee.
        See <Link href="/rates#drop-off">drop-off</Link>.
      </p>
    ),
  },
  {
    id: "damage",
    title: "Damage",
    body: (
      <p>
        Report any damage when you return the car. The desk records it with
        photos.
      </p>
    ),
  },
  {
    id: "cancellation",
    title: "Cancellation",
    body: (
      <p>
        You can cancel a booking before pickup. Any cancellation fee or refund
        is shown before you confirm the cancellation.
      </p>
    ),
  },
  {
    id: "about-these-terms",
    title: "About these terms",
    body: (
      <p>
        These are sample terms for a student project, not a real contract. How
        we handle your data is in the{" "}
        <Link href="/privacy">privacy notice</Link>.
      </p>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Rental terms"
      lead="Sample terms for a student project, not a real contract."
      updated={{ iso: "2026-12-05", text: "5 December 2026" }}
      glance={GLANCE}
      sections={SECTIONS}
    />
  );
}
