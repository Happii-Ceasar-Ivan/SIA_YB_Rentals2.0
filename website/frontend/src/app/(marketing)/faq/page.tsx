import type { Metadata } from "next";
import Link from "next/link";
import { PolicyHead } from "@/components/policy/PolicyHead";
import "@/components/policy/policy.css";

export const metadata: Metadata = {
  title: "Questions and answers",
  description:
    "Answers about booking, payment, pickup and return, and your data at YB Rental.",
};

type Item = { q: string; a: React.ReactNode };

const GROUPS: { id: string; title: string; items: Item[] }[] = [
  {
    id: "booking",
    title: "Booking",
    items: [
      {
        q: "What do I need to rent a car?",
        a: (
          <p>
            A valid driver’s licence. You can upload a photo of it while you
            book or later. A branch agent checks it, and the car is only
            released once your licence is verified. A rejected licence comes
            with a reason. See{" "}
            <Link href="/rates#licence">the licence rules</Link>.
          </p>
        ),
      },
      {
        q: "How is the price worked out?",
        a: (
          <p>
            A quote is the number of days times the daily rate, plus any
            drop-off fee. The server works it out and shows it to you before you
            pay. Today’s amounts are on the{" "}
            <Link href="/rates#daily-rates">rates page</Link>.
          </p>
        ),
      },
      {
        q: "Can I return the car to a different branch?",
        a: (
          <p>
            Yes. Returning to a different branch adds a drop-off fee. See{" "}
            <Link href="/rates#drop-off">drop-off at another branch</Link>.
          </p>
        ),
      },
      {
        q: "Can I cancel a booking?",
        a: (
          <p>
            You can cancel before pickup. Any cancellation fee or refund is
            shown before you confirm the cancellation. See{" "}
            <Link href="/rates#cancellation">cancellation</Link>.
          </p>
        ),
      },
    ],
  },
  {
    id: "payment",
    title: "Payment",
    items: [
      {
        q: "How do I pay?",
        a: (
          <p>
            With GCash or a card, through our online checkout. See{" "}
            <Link href="/rates#payment">payment</Link>.
          </p>
        ),
      },
      {
        q: "When is my booking confirmed?",
        a: (
          <p>
            Only after your payment is confirmed. Until then the booking is not
            yours yet.
          </p>
        ),
      },
      {
        q: "What if I do not pay straight away?",
        a: (
          <p>
            An unpaid booking is held for a short time. The pay page shows how
            long. After that it is released and someone else can book the car.
          </p>
        ),
      },
    ],
  },
  {
    id: "pickup-and-return",
    title: "Pickup and return",
    items: [
      {
        q: "What happens at pickup?",
        a: (
          <p>
            Your booking must be paid and your licence verified. At the desk,
            condition photos of the car are taken.
          </p>
        ),
      },
      {
        q: "What if I bring the car back late?",
        a: (
          <p>
            Each started hour late costs the class’s hourly rate. It is added to
            your invoice when you return the car. See the{" "}
            <Link href="/rates#late-returns">late return ladder</Link>.
          </p>
        ),
      },
      {
        q: "What if the car is damaged?",
        a: (
          <p>
            Report it when you return the car. The desk records it with photos.
          </p>
        ),
      },
    ],
  },
  {
    id: "your-data",
    title: "Your data",
    items: [
      {
        q: "Do you keep my card or GCash details?",
        a: (
          <p>
            No. Payments go through the payment gateway. We never see or store
            card numbers or GCash PINs, only a payment reference. Read the{" "}
            <Link href="/privacy">privacy notice</Link>.
          </p>
        ),
      },
      {
        q: "Are these real rates and plates?",
        a: (
          <p>
            No. This is a student project. Rates, plates and branch details are
            sample data.
          </p>
        ),
      },
    ],
  },
];

export default function FaqPage() {
  return (
    <div className="policy-wrap policy-end">
      <PolicyHead
        title="Questions and answers"
        lead="Short answers about booking, paying, picking up and returning a car, and your data."
      />
      {GROUPS.map((g) => (
        <section
          key={g.id}
          id={g.id}
          className="policy-section"
          aria-labelledby={`${g.id}-h`}
        >
          <h2 id={`${g.id}-h`}>{g.title}</h2>
          <div className="faq-group">
            {g.items.map((item) => (
              <details key={item.q} className="faq-item">
                <summary>{item.q}</summary>
                <div className="faq-answer">{item.a}</div>
              </details>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
