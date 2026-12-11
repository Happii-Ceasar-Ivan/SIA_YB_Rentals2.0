"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type BranchCode,
  type Quote,
  type QuoteLine,
  type ShowcaseCar,
} from "@/api";
import { useSession } from "@/api/session/useSession";
import { CLASS_NAME } from "@/components/home/classes";
import { useLit } from "@/components/policy/useLit";
import {
  formatWhen,
  isComplete,
  searchHref,
  toManilaIso,
  type SearchQuery,
} from "@/components/search/search-query";
import { Car } from "@/components/site/Car";
import { branchLabel } from "@/components/site/branch-labels";
import { formatPeso } from "@/components/site/format";
import { LitNumeral } from "@/components/site/LitNumeral";
import { BookingSteps } from "./BookingSteps";
import { CarViewButton } from "@/components/viewer/CarViewButton";
import { ProblemNotice } from "./ProblemNotice";
import {
  carPath,
  loginHref,
  retryWait,
  reviewHref,
  signupHref,
} from "./vehicle-query";
import "./vehicle.css";

type Outcome =
  | {
      key: string;
      quote: Quote;
      free: boolean | null;
      plate?: string;
      look?: ShowcaseCar;
    }
  | { key: string; error: unknown };

type Failure = {
  title: string;
  detail: string;
  retry: boolean;
  signIn?: boolean;
  back?: boolean;
};

// Plain words for each way the quote can fail. Server detail text is never shown raw.
export function failure(error: unknown): Failure {
  if (error instanceof ApiNetworkError) {
    return {
      title: "You're offline, or we can't reach the server.",
      detail: "Check your connection, then try again.",
      retry: true,
    };
  }
  if (error instanceof SessionExpiredError) {
    return {
      title: "Your session ended.",
      detail: "Sign in again and you will come back to this car.",
      retry: false,
      signIn: true,
    };
  }
  if (error instanceof ApiProblem) {
    switch (error.status) {
      case 429:
        return {
          title: "Too many tries.",
          detail: `Try again ${retryWait(error.retryAfterSeconds)}.`,
          retry: true,
        };
      case 409:
        return {
          title: "This car can't be booked right now.",
          detail: "Pick another car for the same dates.",
          retry: false,
          back: true,
        };
      case 404:
        return {
          title: "We can't find this car.",
          detail: "It may have been removed. Pick another car.",
          retry: false,
          back: true,
        };
      case 422:
        return {
          title: "We couldn't price these dates.",
          detail:
            "Check the pick-up and return times and the return branch, then search again.",
          retry: false,
          back: true,
        };
      case 503:
        return {
          title: "Prices are unavailable right now.",
          detail: "Try again in a moment.",
          retry: true,
        };
    }
  }
  return {
    title: "We couldn't get your price.",
    detail: "Try again in a moment.",
    retry: true,
  };
}

// Labels are built from the line's code (the server sends no text).
function lineLabel(line: QuoteLine): { label: string; note?: string } {
  if (line.code === "RENTAL") {
    const days = line.quantity;
    return {
      label:
        days === undefined
          ? "Rental"
          : `Rental, ${days} ${days === 1 ? "day" : "days"}`,
      note:
        line.unit_amount === undefined
          ? undefined
          : `PHP ${formatPeso(line.unit_amount)} a day`,
    };
  }
  if (line.code === "DROPOFF") {
    return {
      label: "Drop-off at another branch",
      note: line.to ? `Return at ${branchLabel(line.to)}` : undefined,
    };
  }
  return { label: String(line.code) };
}

export function Skeleton() {
  return (
    <div aria-busy="true" className="vd-grid vd-skeleton">
      <p role="status" className="bs-hidden">
        Loading your price
      </p>
      <div className="vd-car vd-panel" aria-hidden="true">
        <span className="vd-bar vd-bar-car" />
        <span className="vd-bar vd-bar-title" />
        <span className="vd-bar vd-bar-text" />
        <span className="vd-bar vd-bar-text" />
      </div>
      <div className="vd-quote on-dark vd-panel" aria-hidden="true">
        <span className="vd-bar vd-bar-line" />
        <span className="vd-bar vd-bar-line" />
        <LitNumeral text="–,–––" lit={false} />
      </div>
    </div>
  );
}

export function QuotePanel({ quote, lit }: { quote: Quote; lit: boolean }) {
  return (
    <section className="vd-quote on-dark vd-panel" aria-labelledby="vd-quote-h">
      <h2 id="vd-quote-h" className="vd-h2">
        Your price
      </h2>
      <ul className="vd-lines">
        {quote.lines.map((line, i) => {
          const { label, note } = lineLabel(line);
          return (
            <li key={`${line.code}-${i}`}>
              <span className="vd-line-text">
                <span className="vd-line-label">{label}</span>
                {note && <span className="vd-line-note">{note}</span>}
              </span>
              {line.amount === null ? (
                <span className="vd-tbd">To be set</span>
              ) : (
                <span className="vd-amount">
                  <span className="vd-cur">{quote.currency}</span>
                  <LitNumeral
                    text={formatPeso(line.amount)}
                    lit={lit}
                    size="board"
                  />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="vd-total">
        <span className="vd-total-label">
          {quote.dropoff_fee_pending ? "Total so far" : "Total"}
        </span>
        <span className="vd-amount">
          <span className="vd-cur">{quote.currency}</span>
          <LitNumeral text={formatPeso(quote.amount)} lit={lit} />
        </span>
      </p>
      {quote.dropoff_fee_pending && (
        <p className="vd-fine">
          The drop-off fee is not set yet. It is not in the total and is settled
          when you return the car.
        </p>
      )}
    </section>
  );
}

// Step "Car", second half: the chosen car and the server's quote for these
// dates. The URL holds everything, so a refresh keeps the state. The browser
// never adds, multiplies or rounds a price.
export function VehicleScreen({
  id,
  query,
}: {
  id: number | null;
  query: SearchQuery;
}) {
  const session = useSession();
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const { start, end, returnBranch } = query;
  const valid = id !== null && isComplete(query);
  const key = `${id}|${start}|${end}|${returnBranch}|${attempt}`;

  useEffect(() => {
    if (!valid || id === null) return;
    let live = true;
    const startIso = toManilaIso(start);
    const endIso = toManilaIso(end);
    // The quote does not check availability, so ask for the free cars too.
    Promise.allSettled([
      api.quote({
        vehicle_id: id,
        start: startIso,
        end: endIso,
        return_branch: (returnBranch || undefined) as BranchCode | undefined,
      }),
      api.availability({ start: startIso, end: endIso }),
    ]).then(([q, a]) => {
      if (!live) return;
      if (q.status === "rejected") return setOutcome({ key, error: q.reason });
      const found =
        a.status === "fulfilled"
          ? a.value.vehicles.find((v) => v.id === id)
          : undefined;
      setOutcome({
        key,
        quote: q.value,
        free: a.status === "fulfilled" ? found !== undefined : null,
        plate: found?.plate,
        // The car's own 3D look, from the availability data. A car with no look has no button.
        look:
          found?.look_code && found.paint_color && found.condition
            ? {
                plate: found.plate,
                vehicle_class: found.vehicle_class,
                look_code: found.look_code,
                paint_color: found.paint_color,
                condition: found.condition,
              }
            : undefined,
      });
    });
    return () => {
      live = false;
    };
  }, [valid, id, key, start, end, returnBranch]);

  const current = outcome?.key === key ? outcome : null;
  const quote = current && "quote" in current ? current.quote : null;
  const lit = useLit(quote !== null);

  const here = id === null ? "/search" : carPath(id, query);
  const back = (
    <Link className="vd-secondary" href={searchHref(query)}>
      Back to search
    </Link>
  );

  let body;
  if (!valid) {
    body = (
      <div className="vd-plain" role="status">
        <p>
          <strong>
            {id === null
              ? "We can't tell which car this is."
              : "We need your pick-up and return dates."}
          </strong>
        </p>
        <p>Search for a car and choose one from the list.</p>
        <p>
          <Link className="vd-secondary" href={searchHref(query)}>
            Go to search
          </Link>
        </p>
      </div>
    );
  } else if (!current) {
    body = <Skeleton />;
  } else if ("error" in current) {
    const f = failure(current.error);
    body = (
      <ProblemNotice title={f.title}>
        <p>{f.detail}</p>
        <p className="vd-actions-row">
          {f.retry && (
            <button
              type="button"
              className="vd-secondary"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </button>
          )}
          {f.signIn && (
            <Link className="vd-secondary" href={loginHref(here)}>
              Sign in
            </Link>
          )}
          {(f.back || f.retry) && back}
        </p>
      </ProblemNotice>
    );
  } else {
    const q = current.quote;
    const gone = current.free === false;
    const review = reviewHref(id!, query, query.branch || q.pickup_branch);
    const anonymous = session.status === "anonymous";
    body = (
      <>
        {gone && (
          <ProblemNotice title="Someone just booked this car.">
            <p>It is not free for these dates any more. Pick another car.</p>
            <p>{back}</p>
          </ProblemNotice>
        )}
        <div className="vd-grid">
          <section className="vd-car vd-panel" aria-labelledby="vd-car-h">
            <Car
              vehicleClass={q.vehicle_class}
              tone="light"
              className="vd-car-art"
            />
            <h2 id="vd-car-h" className="vd-h2">
              {CLASS_NAME[q.vehicle_class]}
            </h2>
            {current.plate && (
              <p>
                <span className="vd-plate">{current.plate}</span>
              </p>
            )}
            {current.look && (
              <div className="vd-view3d">
                <CarViewButton car={current.look} />
              </div>
            )}
            <dl className="vd-facts">
              <div>
                <dt>Pick up</dt>
                <dd>
                  {branchLabel(q.pickup_branch)}
                  <br />
                  {formatWhen(start)}
                </dd>
              </div>
              <div>
                <dt>Return</dt>
                <dd>
                  {branchLabel(q.return_branch)}
                  <br />
                  {formatWhen(end)}
                </dd>
              </div>
            </dl>
          </section>
          <QuotePanel quote={q} lit={lit} />
        </div>
        <div className="vd-actions">
          {session.status === "unknown" || gone ? (
            <button type="button" className="vd-reserve" disabled>
              Reserve
            </button>
          ) : (
            <Link
              className="vd-reserve"
              href={anonymous ? loginHref(review) : review}
            >
              Reserve
            </Link>
          )}
          {gone ? (
            <p className="vd-fine">Reserve is off because the car is taken.</p>
          ) : anonymous ? (
            <p className="vd-fine">
              Next you sign in or{" "}
              <Link href={signupHref(review)}>create an account</Link>. Your
              price stays as shown.
            </p>
          ) : null}
          {!gone && back}
        </div>
      </>
    );
  }

  return (
    <div className="vd">
      <aside className="vd-steps">
        <BookingSteps current={1} />
      </aside>
      <div className="vd-body">
        <h1>Your car</h1>
        {body}
      </div>
    </div>
  );
}
