import Link from "next/link";
import { isValidElement, type ReactNode } from "react";

export type FaqItem = { id: string; q: string; a: ReactNode };
export type FaqGroup = { id: string; title: string; items: FaqItem[] };

// Every id is stable: /faq#<id> opens that answer.
export const FAQ_GROUPS: FaqGroup[] = [
  {
    id: "booking",
    title: "Booking",
    items: [
      {
        id: "what-do-i-need",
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
        id: "how-is-the-price-worked-out",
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
        id: "different-branch",
        q: "Can I return the car to a different branch?",
        a: (
          <p>
            Yes. Returning to a different branch adds a drop-off fee. The amount
            depends on the two branches and is shown in your quote before you
            pay; some amounts are still to be set. See{" "}
            <Link href="/rates#drop-off">drop-off at another branch</Link>.
          </p>
        ),
      },
      {
        id: "cancel-a-booking",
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
        id: "how-do-i-pay",
        q: "How do I pay?",
        a: (
          <p>
            With GCash or a card, through our online checkout. See{" "}
            <Link href="/rates#payment">payment</Link>.
          </p>
        ),
      },
      {
        id: "when-is-it-confirmed",
        q: "When is my booking confirmed?",
        a: (
          <p>
            Only after your payment is confirmed. Until then the booking is not
            yours yet.
          </p>
        ),
      },
      {
        id: "if-i-do-not-pay",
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
        id: "at-pickup",
        q: "What happens at pickup?",
        a: (
          <p>
            Your booking must be paid and your licence verified. At the desk,
            condition photos of the car are taken.
          </p>
        ),
      },
      {
        id: "late-return",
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
        id: "damage",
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
        id: "card-details",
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
        id: "real-rates",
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

// Plain text of a React node (server side), so the FAQ search can match
// answers as well as questions without a second copy of every answer.
function nodeText(n: ReactNode): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join(" ");
  if (isValidElement(n)) {
    return nodeText((n.props as { children?: ReactNode }).children);
  }
  return "";
}

export function faqTexts(groups: FaqGroup[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of groups) {
    for (const item of g.items) out[item.id] = `${item.q} ${nodeText(item.a)}`;
  }
  return out;
}
