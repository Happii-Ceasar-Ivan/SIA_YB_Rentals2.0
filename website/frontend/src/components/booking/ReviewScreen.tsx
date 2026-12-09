"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  reserveWithKey,
  SessionExpiredError,
  type AvailabilityResponse,
  type BranchCode,
  type Quote,
  type ReserveRequest,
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
import { LicenceReminder } from "@/components/you/LicenceReminder";
import { safeNext, withNext } from "@/components/you/next-path";
import { BookingSteps } from "./BookingSteps";
import { ProblemNotice } from "./ProblemNotice";
import { carPath, retryWait, reviewHref } from "./vehicle-query";
import { failure, QuotePanel, Skeleton } from "./VehicleScreen";
import "./vehicle.css";

type Others = AvailabilityResponse["vehicles"];

// What went wrong with the last Reserve. Server text is never shown raw.
type Problem =
  | { kind: "offline" }
  | { kind: "taken"; others: Others | null | undefined } // undefined = loading, null = failed
  | { kind: "invalid"; lines: string[] }
  | { kind: "wait"; seconds?: number }
  | { kind: "session" }
  | { kind: "forbidden" }
  | { kind: "other" };

type Loaded = { key: string; quote: Quote } | { key: string; error: unknown };

const FIELD_TEXT: Record<string, string> = {
  start: "Check the pick-up date and time.",
  end: "Check the return date and time. It must be after pick-up.",
  return_branch: "Choose a return branch from the list.",
  vehicle_id: "We can't tell which car this is.",
};
const RULE_TEXT = "Something about this booking is not allowed.";
const OTHER_TEXT = "Check your booking details.";

/** errors[] in plain words: `code` items first (rules), then `field` items. */
function invalidLines(err: ApiProblem): string[] {
  const out: string[] = [];
  for (const e of err.problem.errors ?? []) {
    const text = e.code
      ? RULE_TEXT
      : e.field
        ? (FIELD_TEXT[e.field.split(".").pop() ?? ""] ?? OTHER_TEXT)
        : OTHER_TEXT;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

function classify(err: unknown): Problem {
  if (err instanceof ApiNetworkError) return { kind: "offline" };
  if (err instanceof SessionExpiredError) return { kind: "session" };
  if (err instanceof ApiProblem) {
    if (err.status === 409) return { kind: "taken", others: undefined };
    if (err.status === 422)
      return { kind: "invalid", lines: invalidLines(err) };
    if (err.status === 429)
      return { kind: "wait", seconds: err.retryAfterSeconds };
    if (err.status === 403) return { kind: "forbidden" };
  }
  return { kind: "other" };
}

// Step "Reserve": a fresh server quote, then POST /reservations with the trip's
// Idempotency-Key (kept in sessionStorage by reserveWithKey, so a refresh or a
// "Try again" never books twice). The URL holds the trip. The browser never
// adds, multiplies or rounds a price.
export function ReviewScreen({
  id,
  query,
}: {
  id: number | null;
  query: SearchQuery;
}) {
  const session = useSession();
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const busyRef = useRef(false);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const { start, end, returnBranch } = query;
  const valid = id !== null && isComplete(query);
  const here = valid ? reviewHref(id, query, query.branch) : "/book/review";
  const loginHere = withNext("/login", safeNext(here));
  const key = `${id}|${start}|${end}|${returnBranch}|${attempt}`;
  const anonymous = session.status === "anonymous";

  // Needs a signed-in customer; come back to this page after signing in.
  useEffect(() => {
    if (valid && anonymous) router.replace(loginHere);
  }, [valid, anonymous, loginHere, router]);

  useEffect(() => {
    if (!valid || id === null) return;
    let live = true;
    api
      .quote({
        vehicle_id: id,
        start: toManilaIso(start),
        end: toManilaIso(end),
        return_branch: (returnBranch || undefined) as BranchCode | undefined,
      })
      .then(
        (quote) => live && setLoaded({ key, quote }),
        (error: unknown) => live && setLoaded({ key, error }),
      );
    return () => {
      live = false;
    };
  }, [valid, id, key, start, end, returnBranch]);

  useEffect(() => () => clearTimeout(waitTimer.current), []);

  const current = loaded?.key === key ? loaded : null;
  const quote = current && "quote" in current ? current.quote : null;
  const lit = useLit(quote !== null);

  async function reserve(q: Quote) {
    if (busyRef.current || waiting || id === null) return;
    busyRef.current = true;
    setBusy(true);
    setProblem(null);
    const body: ReserveRequest = {
      vehicle_id: id,
      start: toManilaIso(start),
      end: toManilaIso(end),
      return_branch: (returnBranch || undefined) as BranchCode | undefined,
    };
    try {
      const created = await reserveWithKey(api, body);
      // Stay busy: the page is leaving for the pay step.
      router.push(`/book/pay/${encodeURIComponent(created.reservation_id)}`);
      return;
    } catch (err) {
      const p = classify(err);
      setProblem(p);
      if (p.kind === "wait") {
        setWaiting(true);
        clearTimeout(waitTimer.current);
        waitTimer.current = setTimeout(
          () => setWaiting(false),
          (p.seconds && p.seconds > 0 ? p.seconds : 60) * 1000,
        );
      }
      if (p.kind === "taken") {
        api
          .availability({
            start: body.start,
            end: body.end,
            branch: q.pickup_branch,
            vehicle_class: q.vehicle_class,
          })
          .then(
            (a) => a.vehicles,
            () => null,
          )
          .then((others) =>
            setProblem((cur) =>
              cur?.kind === "taken" ? { kind: "taken", others } : cur,
            ),
          );
      }
    }
    busyRef.current = false;
    setBusy(false);
  }

  const back = (
    <Link className="vd-secondary" href={searchHref(query)}>
      Back to search
    </Link>
  );

  function notice(p: Problem, q: Quote) {
    const tryAgain = (
      <button type="button" className="vd-secondary" onClick={() => reserve(q)}>
        Try again
      </button>
    );
    switch (p.kind) {
      case "offline":
        return (
          <ProblemNotice title="You're offline, or we can't reach the server.">
            <p>
              Your booking was not sent twice. Check your connection, then try
              again. It is safe: you can&rsquo;t be booked twice.
            </p>
            <p className="vd-actions-row">{tryAgain}</p>
          </ProblemNotice>
        );
      case "taken": {
        const name = CLASS_NAME[q.vehicle_class];
        return (
          <ProblemNotice title="Someone just booked this car.">
            <p>It is not free for these dates any more.</p>
            {p.others === undefined ? (
              <p role="status">Looking for other free cars</p>
            ) : p.others === null || p.others.length === 0 ? (
              <p>
                {p.others === null
                  ? "Search again to see the cars that are still free."
                  : `No other ${name} is free at ${branchLabel(q.pickup_branch)} for these dates. Try other dates.`}
              </p>
            ) : (
              <>
                <p>These cars are free for the same dates:</p>
                <ul className="vd-others">
                  {p.others.map((v) => (
                    <li key={v.id}>
                      <Link
                        href={carPath(v.id, {
                          ...query,
                          branch: v.branch,
                          vehicleClass: v.vehicle_class,
                        })}
                      >
                        {CLASS_NAME[v.vehicle_class]} {v.plate},{" "}
                        {branchLabel(v.branch)}
                      </Link>{" "}
                      <span className="vd-fine">
                        PHP {formatPeso(v.daily_rate)} a day
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="vd-actions-row">{back}</p>
          </ProblemNotice>
        );
      }
      case "invalid":
        return (
          <ProblemNotice title="We couldn't reserve with these details.">
            {p.lines.length ? (
              <ul>
                {p.lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            ) : (
              <p>Go back to search and choose the car again.</p>
            )}
            <p className="vd-actions-row">{back}</p>
          </ProblemNotice>
        );
      case "wait":
        return (
          <ProblemNotice title="Too many tries.">
            <p>Try again {retryWait(p.seconds)}.</p>
          </ProblemNotice>
        );
      case "session":
        return (
          <ProblemNotice title="Your session ended.">
            <p>Sign in again and you will come back to this booking.</p>
            <p className="vd-actions-row">
              <Link className="vd-secondary" href={loginHere}>
                Sign in
              </Link>
            </p>
          </ProblemNotice>
        );
      case "forbidden":
        return (
          <ProblemNotice title="This account can't make bookings.">
            <p>Sign in with a customer account to book a car.</p>
          </ProblemNotice>
        );
      default:
        return (
          <ProblemNotice title="We couldn't reserve this car.">
            <p>Try again in a moment.</p>
            <p className="vd-actions-row">{tryAgain}</p>
          </ProblemNotice>
        );
    }
  }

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
  } else if (!current || session.status !== "authenticated") {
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
            <Link className="vd-secondary" href={loginHere}>
              Sign in
            </Link>
          )}
          {(f.back || f.retry) && back}
        </p>
      </ProblemNotice>
    );
  } else {
    const q = current.quote;
    const taken = problem?.kind === "taken";
    body = (
      <>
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
        {problem && notice(problem, q)}
        <div className="vd-actions">
          <button
            type="button"
            className="vd-reserve"
            disabled={busy || waiting || taken}
            aria-busy={busy || undefined}
            onClick={() => reserve(q)}
          >
            {busy ? "Reserving…" : "Reserve"}
          </button>
          <p className="vd-fine">
            {taken
              ? "Reserve is off because the car is taken."
              : "We hold the car for 15 minutes while you pay."}
          </p>
          {!taken && back}
        </div>
        {/* After the content: it appears once the licence lookup ends, and must not push the price down. */}
        <LicenceReminder returnTo={here} />
      </>
    );
  }

  return (
    <div className="vd">
      <aside className="vd-steps">
        <BookingSteps current={3} />
      </aside>
      <div className="vd-body">
        <h1>Review and reserve</h1>
        {body}
      </div>
    </div>
  );
}
