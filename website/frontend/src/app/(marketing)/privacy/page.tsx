import type { Metadata } from "next";
import { PolicyHead } from "@/components/policy/PolicyHead";
import "@/components/policy/policy.css";

export const metadata: Metadata = {
  title: "Privacy notice",
  description:
    "What personal data YB Rental collects, why, who sees it, how it is protected, and your rights under the Data Privacy Act of 2012 (RA 10173).",
};

const SECTIONS = [
  ["who-we-are", "Who we are"],
  ["what-we-collect", "What we collect"],
  ["why", "Why we use it"],
  ["legal-basis", "Legal basis"],
  ["who-sees-it", "Who sees it"],
  ["protection", "How we protect it"],
  ["retention", "How long we keep it"],
  ["your-rights", "Your rights under RA 10173"],
  ["breaches", "Breaches"],
  ["contact", "Contact"],
] as const;

export default function PrivacyPage() {
  return (
    <div className="policy-wrap policy-end">
      <PolicyHead
        title="Privacy notice"
        lead="This notice says what personal data we collect, why, and what you can do about it. It follows the Data Privacy Act of 2012 (RA 10173)."
        updated={{ iso: "2026-12-05", text: "5 December 2026" }}
      />

      <nav aria-label="On this page" className="policy-section">
        <h2>On this page</h2>
        <ol className="policy-toc">
          {SECTIONS.map(([id, title]) => (
            <li key={id}>
              <a href={`#${id}`}>{title}</a>
            </li>
          ))}
        </ol>
      </nav>

      <section
        id="who-we-are"
        className="policy-section"
        aria-labelledby="who-we-are-h"
      >
        <h2 id="who-we-are-h">Who we are</h2>
        <p>
          YB Rental is a student project: a car rental website with sample data.
          The rates, plates and branches are not real.
        </p>
      </section>

      <section
        id="what-we-collect"
        className="policy-section"
        aria-labelledby="what-we-collect-h"
      >
        <h2 id="what-we-collect-h">What we collect</h2>
        <ul>
          <li>
            Your account: name, email, mobile number, and address if you give
            one. Your password is stored only as a hash.
          </li>
          <li>Your driver’s licence number, expiry date and photo.</li>
          <li>Your bookings and invoices.</li>
          <li>
            Payment references from the payment gateway. We never see or store
            card numbers or GCash PINs.
          </li>
          <li>Security and access logs.</li>
        </ul>
      </section>

      <section id="why" className="policy-section" aria-labelledby="why-h">
        <h2 id="why-h">Why we use it</h2>
        <ul>
          <li>To make and manage your bookings.</li>
          <li>To check your driver’s licence.</li>
          <li>To take payment.</li>
          <li>To send you messages about your booking.</li>
          <li>To keep the service secure.</li>
        </ul>
      </section>

      <section
        id="legal-basis"
        className="policy-section"
        aria-labelledby="legal-basis-h"
      >
        <h2 id="legal-basis-h">Legal basis</h2>
        <p>
          We use your data because you agreed to it when you signed up, and
          because we need it to carry out the rental contract with you.
        </p>
      </section>

      <section
        id="who-sees-it"
        className="policy-section"
        aria-labelledby="who-sees-it-h"
      >
        <h2 id="who-sees-it-h">Who sees it</h2>
        <p>
          Branch staff and admins see only what their role needs. The payment
          gateway sees what it needs to take your payment.
        </p>
      </section>

      <section
        id="protection"
        className="policy-section"
        aria-labelledby="protection-h"
      >
        <h2 id="protection-h">How we protect it</h2>
        <ul>
          <li>Licence numbers are encrypted.</li>
          <li>
            Licence photos are kept in private storage and reached only through
            short-lived links.
          </li>
          <li>Access is controlled and logged.</li>
        </ul>
      </section>

      <section
        id="retention"
        className="policy-section"
        aria-labelledby="retention-h"
      >
        <h2 id="retention-h">How long we keep it</h2>
        <p>
          Only as long as needed for your rentals and legal records. The exact
          periods are being set.
        </p>
      </section>

      <section
        id="your-rights"
        className="policy-section"
        aria-labelledby="your-rights-h"
      >
        <h2 id="your-rights-h">Your rights under RA 10173</h2>
        <ul>
          <li>To be informed about how your data is used.</li>
          <li>To access the data we hold about you.</li>
          <li>To correct data that is wrong.</li>
          <li>To object to how your data is used.</li>
          <li>To ask for your data to be erased.</li>
          <li>
            To get your data in a form you can take elsewhere (data
            portability).
          </li>
          <li>
            To complain to the National Privacy Commission at{" "}
            <a href="https://privacy.gov.ph" rel="noopener noreferrer">
              privacy.gov.ph
            </a>
            .
          </li>
        </ul>
      </section>

      <section
        id="breaches"
        className="policy-section"
        aria-labelledby="breaches-h"
      >
        <h2 id="breaches-h">Breaches</h2>
        <p>
          If personal data is breached, we notify the National Privacy
          Commission and the people affected within 72 hours of knowing.
        </p>
      </section>

      <section
        id="contact"
        className="policy-section"
        aria-labelledby="contact-h"
      >
        <h2 id="contact-h">Contact</h2>
        <p>
          <a href="mailto:privacy@ybrental.example">privacy@ybrental.example</a>{" "}
          (sample address for this student project)
        </p>
      </section>
    </div>
  );
}
