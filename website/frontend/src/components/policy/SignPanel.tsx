import type { ReactNode } from "react";
import "./policy.css";

// A bolted sign panel: an Asphalt Panel head carrying the number and title,
// a light (or, with `dark`, asphalt) body, and an optional one-line key fact
// set on a plate. Used by the rates page and the privacy and terms pages.
export function SignPanel({
  id,
  no,
  title,
  fact,
  dark = false,
  children,
}: {
  id: string;
  no: string;
  title: string;
  fact?: string;
  dark?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={`sign-panel${dark ? " is-dark on-dark" : ""}`}
      aria-labelledby={`${id}-h`}
    >
      <header className="sign-head">
        <span className="sign-no" aria-hidden="true">
          {no}
        </span>
        <h2 id={`${id}-h`}>{title}</h2>
      </header>
      <div className="sign-body">
        {fact && <p className="key-plate">{fact}</p>}
        {children}
      </div>
    </section>
  );
}
