import type { ReactNode } from "react";
import { BookingSteps } from "@/components/booking/BookingSteps";
import "./you.css";

// Layout of the "You" step. Inside the booking the steps column stays at the
// side (step 2); a plain sign-in has no steps and a single centred column.
export function YouFrame({
  booking,
  title,
  children,
}: {
  booking: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={booking ? "yu is-booking" : "yu"}>
      {booking && (
        <aside className="yu-steps">
          <BookingSteps current={2} />
        </aside>
      )}
      <div className="yu-body">
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function Busy() {
  return <span className="yu-spinner" aria-hidden="true" />;
}
