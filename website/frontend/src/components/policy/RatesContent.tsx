"use client";

import Link from "next/link";
import { branchLabel } from "@/components/site/branch-labels";
import { LoadProblem } from "@/components/site/LoadProblem";
import { RATES_ERROR, useRateCard } from "@/components/site/data";
import { formatPeso } from "@/components/site/format";
import { BookingSteps } from "./BookingSteps";
import { CLASS_NAME } from "@/components/home/classes";
import { Ladder } from "./Ladder";
import { PolicyHead } from "./PolicyHead";
import { RateBoard } from "./RateBoard";
import { SectionNav, type NavItem } from "./SectionNav";
import { SignPanel } from "./SignPanel";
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

const SECTIONS: NavItem[] = [
  { id: "daily-rates", label: "Daily rates" },
  { id: "licence", label: "Licence" },
  { id: "payment", label: "Payment" },
  { id: "cancellation", label: "Cancellation" },
  { id: "late-returns", label: "Late returns" },
  { id: "drop-off", label: "Drop-off" },
];

export function RatesContent() {
  const rates = useRateCard();
  const data = rates.status === "ready" ? rates.data : undefined;

  return (
    <div className="policy-page">
      <div className="rates-mast on-dark">
        <div className="policy-wrap">
          <PolicyHead
            title="Rates and policies"
            lead="What a car costs, what we ask of you, and what happens if something changes. Rates, plates and branch details on this site are sample data for a student project."
          />

          <section className="mast-block" aria-labelledby="board-h">
            <div className="mast-line">
              <h2 id="board-h">Rate board</h2>
              <p className="mast-note" role={data ? undefined : "status"}>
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
              </p>
            </div>
            <RateBoard rates={data} />
            {rates.status === "error" && (
              <LoadProblem message={RATES_ERROR} onRetry={rates.retry} />
            )}
            <noscript>
              <p className="mast-note">
                Turn on JavaScript to see today’s rates.
              </p>
            </noscript>
          </section>

          <section className="mast-block" aria-labelledby="steps-h">
            <h2 id="steps-h">How a booking works</h2>
            <BookingSteps />
          </section>
        </div>
      </div>

      <div className="policy-wrap policy-end">
        <div className="policy-layout">
          <SectionNav items={SECTIONS} variant="rail" />

          <div className="policy-main">
            <SignPanel
              id="daily-rates"
              no="01"
              title="Daily rates"
              fact="Quote shown before you pay"
            >
              <p>
                A quote is the number of days times the daily rate, plus any
                drop-off fee. The server works it out and shows it to you before
                you pay.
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
                            <td className="num">
                              PHP {formatPeso(c.daily_rate)}
                            </td>
                            <td className="num">
                              PHP {formatPeso(c.overdue_hourly_rate)}
                            </td>
                          </tr>
                        ))
                      : (
                          [
                            "ECONOMY_SEDAN",
                            "FAMILY_SUV",
                            "PREMIUM_VAN",
                          ] as const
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
              <noscript>
                <p className="policy-note">
                  Turn on JavaScript to see today’s rates.
                </p>
              </noscript>
            </SignPanel>

            <SignPanel
              id="licence"
              no="02"
              title="Driver’s licence"
              fact="Verified before pickup"
            >
              <ul className="chips" aria-label="Quick facts">
                <li className="chip">Upload now or later</li>
                <li className="chip">Checked by a branch agent</li>
              </ul>
              <p>
                You need a valid driver’s licence. You can upload a photo of it
                while you book or later. A branch agent checks it, and the car
                is only released once your licence is verified. If a licence is
                rejected, the agent gives you a reason.
              </p>
            </SignPanel>

            <SignPanel
              id="payment"
              no="03"
              title="Payment"
              fact="Confirmed after payment"
            >
              <ul className="chips" aria-label="Ways to pay">
                <li className="chip">GCash</li>
                <li className="chip">Card</li>
              </ul>
              <p>
                Pay with GCash or a card through our online checkout. Your
                booking is confirmed only after the payment is confirmed. An
                unpaid booking is held for a short time, the pay page shows how
                long, and then it is released.
              </p>
              <p>
                At pickup the booking must be paid and condition photos are
                taken at the desk.
              </p>
            </SignPanel>

            <SignPanel
              id="cancellation"
              no="04"
              title="Cancellation"
              fact="Cancel before pickup"
            >
              <p>You can cancel a booking before pickup.</p>
              <p>
                Any cancellation fee or refund is shown before you confirm the
                cancellation.
              </p>
            </SignPanel>

            <SignPanel
              id="late-returns"
              no="05"
              title="Late returns"
              fact="Charged per started hour"
              dark
            >
              <p>
                Each started hour you are late costs the class’s hourly rate.
                The amount is added to your invoice when you return the car. The
                ladder shows what you would owe after each hour, up to six.
              </p>
              <Ladder rates={data} />
              <p className="ladder-note" role={data ? undefined : "status"}>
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
              </p>
              <noscript>
                <p className="ladder-note">
                  Turn on JavaScript to see today’s rates.
                </p>
              </noscript>
            </SignPanel>

            <SignPanel
              id="drop-off"
              no="06"
              title="Drop-off at another branch"
              fact="Other branch adds a drop-off fee"
            >
              <p>
                You can return the car to a different branch from the one you
                picked it up at. That adds a drop-off fee.
              </p>
              <p>
                {data || rates.status === "error"
                  ? "The fee for your trip is shown in your quote before you pay."
                  : "Loading rates"}
              </p>
              {data && (
                <ul>
                  {data.dropoff_fees.map((d) => (
                    <li key={`${d.from}-${d.to}`}>
                      {branchLabel(d.from)} and {branchLabel(d.to)}:{" "}
                      {d.fee === null
                        ? "to be set"
                        : `PHP ${formatPeso(d.fee)}`}
                    </li>
                  ))}
                </ul>
              )}
              <p className="policy-note">
                More answers are in the{" "}
                <Link href="/faq">questions and answers</Link>. Rules for
                renting are in the <Link href="/terms">rental terms</Link>.
              </p>
            </SignPanel>
          </div>
        </div>
      </div>
    </div>
  );
}
