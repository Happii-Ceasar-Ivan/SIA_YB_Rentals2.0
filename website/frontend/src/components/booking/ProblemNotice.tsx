import type { ReactNode } from "react";
import "./booking.css";

// problem+json shown in plain words (DESIGN.md "Problem notice"): a bold first
// sentence saying what happened, then what to do. `role="alert"` because it
// appears after an action.
export function ProblemNotice({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="problem" role="alert">
      <p>
        <strong>{title}</strong>
      </p>
      {children}
    </div>
  );
}
