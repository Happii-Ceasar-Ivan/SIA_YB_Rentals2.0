"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  type AvailabilityResponse,
  type BranchCode,
  type VehicleClass,
} from "@/api";
import { BookingSteps } from "@/components/booking/BookingSteps";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { CLASS_NAME } from "@/components/home/classes";
import { branchLabel } from "@/components/site/branch-labels";
import { useBranches } from "@/components/site/data";
import { BoardSkeleton, ResultsBoard } from "./ResultsBoard";
import { SearchForm } from "./SearchForm";
import {
  formatWhen,
  isComplete,
  searchHref,
  toManilaIso,
  type SearchQuery,
} from "./search-query";
import "./search.css";

type Result =
  | { key: string; data: AvailabilityResponse; error?: undefined }
  | { key: string; error: unknown; data?: undefined };

function problemText(error: unknown): { title: string; detail: string } {
  if (error instanceof ApiNetworkError) {
    return {
      title: "You're offline, or we can't reach the server.",
      detail: "Check your connection, then try again.",
    };
  }
  if (error instanceof ApiProblem) {
    const p = error.problem;
    return {
      title: p.detail ? p.title : "We couldn't search for cars.",
      detail: p.detail ?? p.title,
    };
  }
  return {
    title: "We couldn't show the cars.",
    detail: "Try again in a moment.",
  };
}

const plural = (n: number) => (n === 1 ? "1 free car" : `${n} free cars`);

// Step "Car" of the booking flow: search form on top, the server's free cars
// below. The URL is the source of truth, so refresh and Back keep the search.
export function SearchScreen({ query }: { query: SearchQuery }) {
  const router = useRouter();
  const branches = useBranches();
  const startRef = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);

  const { branch, vehicleClass, start, end } = query;
  const complete = isComplete(query);
  const href = searchHref(query);
  const key = `${href}#${attempt}`;

  useEffect(() => {
    if (!complete) return;
    let live = true;
    api
      .availability({
        start: toManilaIso(start),
        end: toManilaIso(end),
        branch: (branch || undefined) as BranchCode | undefined,
        vehicle_class: (vehicleClass || undefined) as VehicleClass | undefined,
      })
      .then(
        (data) => live && setResult({ key, data }),
        (error) => live && setResult({ key, error }),
      );
    return () => {
      live = false;
    };
  }, [complete, key, start, end, branch, vehicleClass]);

  const current = result?.key === key ? result : null;
  const busy = complete && !current;

  function onSearch(next: SearchQuery) {
    if (busy) return;
    const nextHref = searchHref(next);
    if (nextHref === href) setAttempt((n) => n + 1);
    else router.push(nextHref);
  }

  const where = branch ? branchLabel(branch) : "any branch";

  return (
    <div className="bk">
      <aside className="bk-steps">
        <BookingSteps current={1} />
      </aside>
      <div className="bk-body">
        <h1>Search</h1>
        <SearchForm
          key={href}
          initial={query}
          branches={branches}
          busy={busy}
          onSearch={onSearch}
          startRef={startRef}
        />
        <section className="bk-results" aria-labelledby="bk-results-h">
          <h2 id="bk-results-h" className="bs-hidden">
            Free cars
          </h2>
          {!complete && (
            <p className="bk-plain" aria-live="polite">
              {start && end
                ? "Your return is before your pick-up. Change a date to see the free cars."
                : "Choose your pick-up and return dates to see the free cars."}
            </p>
          )}
          {busy && (
            <div aria-busy="true">
              <p role="status" className="bs-hidden">
                Loading free cars
              </p>
              <BoardSkeleton />
            </div>
          )}
          {current?.error !== undefined && (
            <ProblemNotice title={problemText(current.error).title}>
              <p>{problemText(current.error).detail}</p>
              <button
                type="button"
                className="bk-secondary"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </button>
            </ProblemNotice>
          )}
          {current?.data && current.data.vehicles.length > 0 && (
            <>
              <p role="status" className="bk-summary">
                <strong>{plural(current.data.count)}</strong>
                <span>
                  {formatWhen(start)} to {formatWhen(end)}
                </span>
              </p>
              <ResultsBoard data={current.data} query={query} />
            </>
          )}
          {current?.data && current.data.vehicles.length === 0 && (
            <div className="bk-empty" role="status">
              <p>
                <strong>No free cars for these dates at {where}.</strong>
                {vehicleClass &&
                  ` Class: ${CLASS_NAME[vehicleClass as VehicleClass]}.`}
              </p>
              <p>Try other dates or another branch.</p>
              <ul className="bk-nearby">
                <li>
                  <button
                    type="button"
                    className="bk-secondary"
                    onClick={() => startRef.current?.focus()}
                  >
                    Change dates
                  </button>
                </li>
                {branches.status === "ready" &&
                  branches.data
                    .filter((b) => b.code !== branch)
                    .map((b) => (
                      <li key={b.code}>
                        <Link
                          className="bk-secondary"
                          href={searchHref({ ...query, branch: b.code })}
                        >
                          Try {branchLabel(b.code)}
                        </Link>
                      </li>
                    ))}
                {branch && (
                  <li>
                    <Link
                      className="bk-secondary"
                      href={searchHref({ ...query, branch: "" })}
                    >
                      Try any branch
                    </Link>
                  </li>
                )}
                {vehicleClass && (
                  <li>
                    <Link
                      className="bk-secondary"
                      href={searchHref({ ...query, vehicleClass: "" })}
                    >
                      Try any class
                    </Link>
                  </li>
                )}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
