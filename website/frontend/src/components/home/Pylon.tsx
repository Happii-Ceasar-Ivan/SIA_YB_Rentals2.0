import type { CSSProperties } from "react";
import type { Branch, RateCard } from "@/api";
import { Car } from "@/components/site/Car";
import type { Loaded } from "@/components/site/data";
import { RATES_ERROR } from "@/components/site/data";
import { formatPeso } from "@/components/site/format";
import { LitNumeral } from "@/components/site/LitNumeral";
import { LoadProblem } from "@/components/site/LoadProblem";
import { CLASS_NAME, CLASS_ORDER } from "./classes";
import { SearchPanel } from "./SearchPanel";

const n = (i: number) => ({ "--n": i }) as CSSProperties;
const PLACEHOLDER = "–,–––";

// The pylon: cap, three class rate panels, the late-return strip, the search.
export function Pylon({
  rates,
  branches,
}: {
  rates: Loaded<RateCard>;
  branches: Loaded<Branch[]>;
}) {
  const ready = rates.status === "ready";
  return (
    <div className="hm-pylon" aria-busy={rates.status === "loading"}>
      <div className="hm-panel hm-cap hm-enter" style={n(0)}>
        <p className="hm-cap-brand">YB Rental</p>
        <p className="hm-cap-sub">Cars by the day</p>
      </div>

      {rates.status === "error" ? (
        <div className="hm-panel hm-problem on-dark">
          <LoadProblem message={RATES_ERROR} onRetry={rates.retry} />
        </div>
      ) : (
        <>
          {rates.status === "loading" && (
            <p role="status" className="hm-sr">
              Loading rates
            </p>
          )}
          {CLASS_ORDER.map((cls, i) => {
            const row = ready
              ? rates.data.classes.find((c) => c.vehicle_class === cls)
              : undefined;
            return (
              <div
                key={cls}
                className="hm-panel hm-rate hm-enter"
                style={n(i + 1)}
              >
                <span className="hm-rate-car">
                  <Car vehicleClass={cls} />
                </span>
                <span className="hm-rate-cls">{CLASS_NAME[cls]}</span>
                <span className="hm-rate-model">
                  {row ? (
                    <>
                      {row.model}
                      <span className="hm-rate-seats">
                        {" · "}
                        {row.seats} seats
                      </span>
                    </>
                  ) : (
                    "\u00a0"
                  )}
                </span>
                <span className="hm-rate-num">
                  <LitNumeral
                    text={row ? formatPeso(row.daily_rate) : PLACEHOLDER}
                    lit={Boolean(row)}
                  />
                  <small>PHP / day</small>
                </span>
              </div>
            );
          })}
          <div className="hm-panel hm-late hm-enter" style={n(4)}>
            <p className="hm-late-head">Late? Charged per started hour</p>
            <ul>
              {CLASS_ORDER.map((cls) => {
                const row = ready
                  ? rates.data.classes.find((c) => c.vehicle_class === cls)
                  : undefined;
                return (
                  <li key={cls}>
                    <span>{CLASS_NAME[cls]}</span>
                    <b>
                      PHP{" "}
                      <LitNumeral
                        text={
                          row
                            ? formatPeso(row.overdue_hourly_rate)
                            : PLACEHOLDER
                        }
                        lit={Boolean(row)}
                        size="board"
                      />
                    </b>
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}

      <noscript>
        <p className="hm-noscript">
          Turn on JavaScript to see today&apos;s rates.
        </p>
      </noscript>

      <SearchPanel branches={branches} />
    </div>
  );
}
