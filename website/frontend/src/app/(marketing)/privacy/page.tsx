import type { Metadata } from "next";
import { LegalPage, type LegalSection } from "@/components/policy/LegalPage";

export const metadata: Metadata = {
  title: "Privacy notice",
  description:
    "What personal data YB Rental collects, why, who sees it, how it is protected, and your rights under the Data Privacy Act of 2012 (RA 10173).",
};

const GLANCE = [
  "YB Rental is a student project with sample data. The rates, plates and branches are not real.",
  "We collect your account, your driver’s licence details and photo, and your bookings.",
  "We never see or store card numbers or GCash PINs, only a payment reference.",
  "Licence numbers are encrypted and licence photos sit in private storage.",
  "You can ask to see, correct, object to or erase your data.",
  "If data is breached, we notify the National Privacy Commission and the people affected within 72 hours of knowing.",
];

const SECTIONS: LegalSection[] = [
  {
    id: "who-we-are",
    title: "Who we are",
    body: (
      <p>
        YB Rental is a student project: a car rental website with sample data.
        The rates, plates and branches are not real.
      </p>
    ),
  },
  {
    id: "what-we-collect",
    title: "What we collect",
    body: (
      <ul>
        <li>
          Your account: name, email, mobile number, and address if you give one.
          Your password is stored only as a hash.
        </li>
        <li>Your driver’s licence number, expiry date and photo.</li>
        <li>Your bookings and invoices.</li>
        <li>
          Payment references from the payment gateway. We never see or store
          card numbers or GCash PINs.
        </li>
        <li>Security and access logs.</li>
      </ul>
    ),
  },
  {
    id: "why",
    title: "Why we use it",
    body: (
      <ul>
        <li>To make and manage your bookings.</li>
        <li>To check your driver’s licence.</li>
        <li>To take payment.</li>
        <li>To send you messages about your booking.</li>
        <li>To keep the service secure.</li>
      </ul>
    ),
  },
  {
    id: "legal-basis",
    title: "Legal basis",
    body: (
      <p>
        We use your data because you agreed to it when you signed up, and
        because we need it to carry out the rental contract with you.
      </p>
    ),
  },
  {
    id: "who-sees-it",
    title: "Who sees it",
    body: (
      <p>
        Branch staff and admins see only what their role needs. The payment
        gateway sees what it needs to take your payment.
      </p>
    ),
  },
  {
    id: "protection",
    title: "How we protect it",
    body: (
      <ul>
        <li>Licence numbers are encrypted.</li>
        <li>
          Licence photos are kept in private storage and reached only through
          short-lived links.
        </li>
        <li>Access is controlled and logged.</li>
      </ul>
    ),
  },
  {
    id: "retention",
    title: "How long we keep it",
    body: (
      <p>
        Only as long as needed for your rentals and legal records. The exact
        periods are being set.
      </p>
    ),
  },
  {
    id: "your-rights",
    title: "Your rights under RA 10173",
    body: (
      <ul>
        <li>To be informed about how your data is used.</li>
        <li>To access the data we hold about you.</li>
        <li>To correct data that is wrong.</li>
        <li>To object to how your data is used.</li>
        <li>To ask for your data to be erased.</li>
        <li>
          To get your data in a form you can take elsewhere (data portability).
        </li>
        <li>
          To complain to the National Privacy Commission at{" "}
          <a href="https://privacy.gov.ph" rel="noopener noreferrer">
            privacy.gov.ph
          </a>
          .
        </li>
      </ul>
    ),
  },
  {
    id: "breaches",
    title: "Breaches",
    body: (
      <p>
        If personal data is breached, we notify the National Privacy Commission
        and the people affected within 72 hours of knowing.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Contact",
    body: (
      <p>
        <a href="mailto:privacy@ybrental.example">privacy@ybrental.example</a>{" "}
        (sample address for this student project)
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy notice"
      lead="This notice says what personal data we collect, why, and what you can do about it. It follows the Data Privacy Act of 2012 (RA 10173)."
      updated={{ iso: "2026-12-05", text: "5 December 2026" }}
      glance={GLANCE}
      sections={SECTIONS}
    />
  );
}
