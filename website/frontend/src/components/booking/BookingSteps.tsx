import "./booking.css";

// The four booking steps, always in this order and in the same margin column
// (DESIGN.md "Signature: Booking steps"). State is never colour alone: a done
// step shows a check mark and the hidden word "completed"; the current step
// carries aria-current="step" and an amber outline; later steps show a number.
export const BOOKING_STEPS = ["Car", "You", "Reserve", "Pay"] as const;

export type StepNumber = 1 | 2 | 3 | 4;

// current="done": the booking is paid and confirmed, so all four steps are complete.
export function BookingSteps({ current }: { current: StepNumber | "done" }) {
  return (
    <ol className="bs on-dark" aria-label="Booking steps">
      {BOOKING_STEPS.map((name, i) => {
        const n = i + 1;
        const state =
          current === "done" || n < current
            ? "done"
            : n === current
              ? "current"
              : "next";
        return (
          <li
            key={name}
            className={`bs-step is-${state}`}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className="bs-dot" aria-hidden="true">
              {state === "done" ? (
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  focusable="false"
                >
                  <path
                    d="M3 8.5l3.2 3.2L13 4.8"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="square"
                  />
                </svg>
              ) : (
                n
              )}
            </span>
            <span className="bs-name">
              {name}
              {state === "done" && (
                <span className="bs-hidden"> completed</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
