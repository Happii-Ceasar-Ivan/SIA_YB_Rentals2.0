"use client";

import Link from "next/link";
import { safeNext, withNext } from "./next-path";
import { useLicenceStatus } from "./useLicenceStatus";
import "./you.css";

// Non-blocking reminder for the booking screens (D-22): shown until the signed-in
// customer has uploaded a licence. A pending or verified licence, a guest, staff, a
// slow or failed lookup: nothing is shown and nothing is blocked. `returnTo` is the
// booking page to come back to after the upload (same-site path only).
export function LicenceReminder({ returnTo }: { returnTo?: string }) {
  const state = useLicenceStatus();
  if (state.status !== "ready" || state.role !== "customer") return null;
  const status = state.licence?.status;
  if (status === "PENDING" || status === "VERIFIED") return null;
  const href = withNext("/book/licence", safeNext(returnTo));

  if (status === "REJECTED") {
    return (
      <div className="yu-reminder is-rejected" role="status">
        <p>
          <strong>Your licence was not accepted.</strong>{" "}
          {state.licence?.reason ?? "Upload a clearer photo of it."} You can
          still book. We need a verified licence at pickup.
        </p>
        <Link className="yu-secondary" href={href}>
          Upload again
        </Link>
      </div>
    );
  }
  return (
    <div className="yu-reminder" role="status">
      <p>
        <strong>Your licence is not uploaded yet.</strong> You can book now. We
        need a verified licence before we hand over the car.
      </p>
      <Link className="yu-secondary" href={href}>
        Upload licence
      </Link>
    </div>
  );
}
