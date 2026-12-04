"use client";

import Link from "next/link";
import { LoadProblem } from "@/components/site/LoadProblem";
import { RATES_ERROR, useRateCard } from "@/components/site/data";
import { formatPeso } from "@/components/site/format";
import { CLASS_NAME, Ladder } from "./Ladder";
import { PolicyHead } from "./PolicyHead";
import "./policy.css";

const dateFmt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// Display only. effective_from is "YYYY-MM-DD" from the server.
function formatDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : dateFmt.format(d);
}

export function RatesContent() {
  const rates = useRateCard();
  const data = rates.status === "ready" ? rates.data : undefined;

  return (
    <>
      <div className="policy-wrap">
        <PolicyHead
          title="Rates and policies"
          lead="What a car costs, what we ask of you, and what happens if something changes. Rates, plates and branch details on this site are sample data for a student project."
        />

        <section
          id="daily-rates"
          className="policy-section"
          aria-labelledby="daily-rates-h"
        >
          <h2 id="daily-rates-h">Daily rates</h2>
          <p>
            A quote is the number of days times the daily rate, plus any
            drop-off fee. The server works it out and shows it to you before you
            pay.
          </p>
          <div
            className="rate-table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Daily rates"
          >
            <table className="rate-table">
              <caption>
                {data ? (
                  <>
                    Rates from{" "}
                    <time dateTime={data.effective_from}>
                      {formatDay(data.effective_from)}
                    </time>
                    . Amounts in PHP.
                  </>
                ) : rates.status === "error" ? (
                  "No rates to show."
                ) : (
                  "Loading rates"
                )}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Class</th>
                  <th scope="col" className="col-extra">
                    Model
                  </th>
                  <th scope="col" className="col-extra">
                    Seats
                  </th>
                  <th scope="col">Per day</th>
                  <th scope="col">Late, per hour</th>
                </tr>
              </thead>
              <tbody>
                {data
                  ? data.classes.map((c) => (
                      <tr key={c.vehicle_class}>
                        <th scope="row">{CLASS_NAME[c.vehicle_class]}</th>
                        <td className="col-extra">{c.model}</td>
                        <td className="col-extra">{c.seats}</td>
                        <td className="num">PHP {formatPeso(c.daily_rate)}</td>
                        <td className="num">
                          PHP {formatPeso(c.overdue_hourly_rate)}
                        </td>
                      </tr>
                    ))
                  : (
                      ["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"] as const
                    ).map((k) => (
                      <tr key={k}>
                        <th scope="row">{CLASS_NAME[k]}</th>
                        <td className="col-extra">-</td>
                        <td className="col-extra">-</td>
                        <td className="num">–,–––</td>
                        <td className="num">–,–––</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          {rates.status === "error" && (
            <LoadProblem message={RATES_ERROR} onRetry={rates.retry} />
          )}
          <noscript>
            <p className="policy-note">
              Turn on JavaScript to see today’s rates.
            </p>
          </noscript>
        </section>

        <section
          id="licence"
          className="policy-section"
          aria-labelledby="licence-h"
        >
          <h2 id="licence-h">Driver’s licence</h2>
          <p>
            You need a valid driver’s licence. You can upload a photo of it
            while you book or later. A branch agent checks it, and the car is
            only released once your licence is verified. If a licence is
            rejected, the agent gives you a reason.
          </p>
        </section>

        <section
          id="payment"
          className="policy-section"
          aria-labelledby="payment-h"
        >
          <h2 id="payment-h">Payment</h2>
          <p>
            Pay with GCash or a card through our online checkout. Your booking
            is confirmed only after the payment is confirmed. An unpaid booking
            is held for a short time, the pay page shows how long, and then it
            is released.
          </p>
          <p>
            At pickup the booking must be paid and condition photos are taken at
            the desk.
          </p>
        </section>

        <section
          id="cancellation"
          className="policy-section"
          aria-labelledby="cancellation-h"
        >
          <h2 id="cancellation-h">Cancellation</h2>
          <p>You can cancel a booking before pickup.</p>
          <p>
            Any cancellation fee or refund is shown before you confirm the
            cancellation.
          </p>
        </section>
      </div>

      <section
        id="late-returns"
        className="ladder-band on-dark"
        aria-labelledby="late-returns-h"
      >
        <div className="policy-wrap">
          <h2 id="late-returns-h">Late returns</h2>
          <p>
            Each started hour you are late costs the class’s hourly rate. The
            amount is added to your invoice when you return the car. The ladder
            shows what you would owe after each hour, up to six.
          </p>
          <Ladder rates={data} />
          {rates.status === "error" && !data ? (
            <LoadProblem message={RATES_ERROR} onRetry={rates.retry} />
          ) : (
            <p className="ladder-note" role={data ? undefined : "status"}>
              {data ? (
                <>
                  Rates from{" "}
                  <time dateTime={data.effective_from}>
                    {formatDay(data.effective_from)}
                  </time>
                  . Amounts in PHP.
                </>
              ) : (
                "Loading rates"
              )}
            </p>
          )}
          <noscript>
            <p className="ladder-note">
              Turn on JavaScript to see today’s rates.
            </p>
          </noscript>
        </div>
      </section>

      <div className="policy-wrap policy-end">
        <section
          id="drop-off"
          className="policy-section"
          aria-labelledby="drop-off-h"
          style={{ paddingTop: 0 }}
        >
          <h2 id="drop-off-h">Drop-off at another branch</h2>
          <p>
            You can return the car to a different branch from the one you picked
            it up at. That adds a drop-off fee.
          </p>
          <p>
            {data ? (
              data.dropoff_fee !== null ? (
                <>The drop-off fee is PHP {formatPeso(data.dropoff_fee)}.</>
              ) : (
                "The fee is shown in your quote before you pay."
              )
            ) : rates.status === "error" ? (
              "The fee is shown in your quote before you pay."
            ) : (
              "Loading rates"
            )}
          </p>
          <p className="policy-note">
            More answers are in the{" "}
            <Link href="/faq">questions and answers</Link>. Rules for renting
            are in the <Link href="/terms">rental terms</Link>.
          </p>
        </section>
      </div>
    </>
  );
}
