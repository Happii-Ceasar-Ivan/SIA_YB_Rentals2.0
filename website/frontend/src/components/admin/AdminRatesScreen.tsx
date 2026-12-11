"use client";

import { CLASS_NAME } from "@/components/home/classes";
import { LoadProblem } from "@/components/site/LoadProblem";
import { RATES_ERROR, useRateCard } from "@/components/site/data";
import { formatPeso } from "@/components/site/format";
import { useSession } from "@/api/session/useSession";
import "@/components/desk/desk.css";
import "./admin.css";
import { RateScheduleForm } from "./RateScheduleForm";

const dayFmt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// Display only. effective_from is "YYYY-MM-DD" from the server.
function formatDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : dayFmt.format(d);
}

/** The rate card exactly as the server sends it. Nothing here edits or adds up. */
export function AdminRatesScreen() {
  const rates = useRateCard();
  const card = rates.status === "ready" ? rates.data : null;
  const isOwner = useSession().user?.role === "owner_admin";

  return (
    <section
      aria-labelledby="admin-rates-title"
      className="desk-page admin-page"
    >
      <div className="desk-page-heading">
        <div>
          <h1 id="admin-rates-title">Rate card</h1>
          <p>
            The rates customers see today, as the server sends them.{" "}
            {isOwner
              ? "You can schedule new rates from a future date below."
              : "Only the owner can schedule new rates."}
          </p>
        </div>
      </div>

      {rates.status === "loading" && (
        <div aria-busy="true" className="desk-skeleton" role="status">
          Loading rates…
        </div>
      )}
      {rates.status === "error" && (
        <LoadProblem message={RATES_ERROR} onRetry={rates.retry} />
      )}

      {card && (
        <>
          <p className="desk-muted">
            Effective from{" "}
            <time dateTime={card.effective_from}>
              {formatDay(card.effective_from)}
            </time>
          </p>

          <h2 className="admin-subhead">Rates by class</h2>
          <div
            aria-label="Rates by class"
            className="desk-table-wrap"
            tabIndex={0}
          >
            <table className="desk-table">
              <caption className="sr-only">
                Daily and overdue rates by class, PHP
              </caption>
              <thead>
                <tr>
                  <th scope="col">Class</th>
                  <th scope="col">Model</th>
                  <th scope="col">Seats</th>
                  <th scope="col">Per day</th>
                  <th scope="col">Late per hour</th>
                </tr>
              </thead>
              <tbody>
                {card.classes.map((c) => (
                  <tr key={c.vehicle_class}>
                    <th scope="row">{CLASS_NAME[c.vehicle_class]}</th>
                    <td>{c.model}</td>
                    <td className="admin-num">{c.seats}</td>
                    <td className="admin-amber">
                      PHP {formatPeso(c.daily_rate)}
                    </td>
                    <td className="admin-amber">
                      PHP {formatPeso(c.overdue_hourly_rate)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 className="admin-subhead">Drop-off fees</h2>
          <div
            aria-label="Drop-off fees"
            className="desk-table-wrap"
            tabIndex={0}
          >
            <table className="desk-table">
              <caption className="sr-only">
                Drop-off fee between two branches, PHP
              </caption>
              <thead>
                <tr>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                  <th scope="col">Fee</th>
                </tr>
              </thead>
              <tbody>
                {card.dropoff_fees.map((d) => (
                  <tr key={`${d.from}-${d.to}`}>
                    <th scope="row">{d.from}</th>
                    <td>{d.to}</td>
                    <td className={d.fee === null ? undefined : "admin-amber"}>
                      {d.fee === null
                        ? "to be set"
                        : `PHP ${formatPeso(d.fee)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="desk-muted">
            Drop-off fees are set by the team and can&apos;t be changed here. A
            fee marked &quot;to be set&quot; is not added to any total yet.
          </p>

          {isOwner && <RateScheduleForm card={card} />}
        </>
      )}
    </section>
  );
}
