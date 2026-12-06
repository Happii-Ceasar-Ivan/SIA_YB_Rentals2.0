"use client";

import type { RateCard, VehicleClass } from "@/api";
import { Car } from "@/components/site/Car";
import { LitNumeral } from "@/components/site/LitNumeral";
import { formatPeso } from "@/components/site/format";
import { CLASS_NAME } from "@/components/home/classes";
import { useLit } from "./useLit";
import "./policy.css";

const ORDER: VehicleClass[] = ["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"];
const PLACEHOLDER = "–,–––";

// The rate board: one pylon panel per class with the server's daily and late
// rates lit. Formatting only; a value that has not arrived stays unlit dashes.
export function RateBoard({ rates }: { rates: RateCard | undefined }) {
  const lit = useLit(rates !== undefined);
  return (
    <ul className="board" aria-label="Daily and late rates by class">
      {ORDER.map((key) => {
        const c = rates?.classes.find((x) => x.vehicle_class === key);
        return (
          <li key={key} className="board-panel">
            <Car vehicleClass={key} />
            <h3 className="board-class">{CLASS_NAME[key]}</h3>
            <p className="board-model">
              {c ? `${c.model}, ${c.seats} seats` : " "}
            </p>
            <dl className="board-rates">
              <div>
                <dt>Per day, PHP</dt>
                <dd>
                  <LitNumeral
                    text={c ? formatPeso(c.daily_rate) : PLACEHOLDER}
                    lit={lit && c !== undefined}
                  />
                </dd>
              </div>
              <div>
                <dt>Late, per hour, PHP</dt>
                <dd>
                  <LitNumeral
                    text={c ? formatPeso(c.overdue_hourly_rate) : PLACEHOLDER}
                    lit={lit && c !== undefined}
                    size="board"
                  />
                </dd>
              </div>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
