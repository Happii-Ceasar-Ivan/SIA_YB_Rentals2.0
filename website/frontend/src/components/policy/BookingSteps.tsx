import "./policy.css";

// Booking steps, marketing strip: Car, You, Reserve, Pay. Each line is a rule
// already stated elsewhere on the page.
const STEPS = [
  {
    name: "Car",
    line: "Pick a class and dates. The server shows your quote before you pay.",
  },
  {
    name: "You",
    line: "Sign in and upload your licence, now or later. An agent verifies it.",
  },
  {
    name: "Reserve",
    line: "An unpaid booking is held for a short time, then released.",
  },
  {
    name: "Pay",
    line: "Pay with GCash or a card. The booking is confirmed after payment.",
  },
];

export function BookingSteps() {
  return (
    <ol className="steps">
      {STEPS.map((s, i) => (
        <li key={s.name} className="step">
          <span className="step-no" aria-hidden="true">
            {i + 1}
          </span>
          <div>
            <h3 className="step-name">{s.name}</h3>
            <p>{s.line}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
