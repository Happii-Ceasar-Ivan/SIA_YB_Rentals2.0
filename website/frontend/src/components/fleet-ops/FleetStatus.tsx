import Link from "next/link";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import type { Notice } from "@/components/you/problem-text";
import "@/components/desk/desk.css";
import "./fleet-ops.css";

export function FleetLoading({ label }: { label: string }) {
  return (
    <div className="desk-skeleton" role="status" aria-busy="true">
      {label}
    </div>
  );
}

/** A load failure in plain words, with "Try again" when a retry makes sense. */
export function FleetProblem({
  notice,
  onRetry,
}: {
  notice: Notice;
  onRetry?: () => void;
}) {
  return (
    <ProblemNotice title={notice.title}>
      {notice.detail && <p>{notice.detail}</p>}
      {onRetry && (
        <button
          className="desk-button is-secondary"
          onClick={onRetry}
          type="button"
        >
          Try again
        </button>
      )}
    </ProblemNotice>
  );
}

export function NotInFleet() {
  return (
    <div className="desk-page fo-page">
      <ProblemNotice title="This vehicle is not in the fleet.">
        <p>
          <Link href="/fleet-ops/vehicles">All vehicles</Link>
        </p>
      </ProblemNotice>
    </div>
  );
}
