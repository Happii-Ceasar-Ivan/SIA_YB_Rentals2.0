"use client";

import { useEffect, useState } from "react";
import type { RateCard, VehicleClass } from "@/api";
import { Car } from "@/components/site/Car";
import { LitNumeral } from "@/components/site/LitNumeral";
import { formatPeso } from "@/components/site/format";
import "./policy.css";

export const CLASS_NAME: Record<VehicleClass, string> = {
  ECONOMY_SEDAN: "Economy Sedan",
  FAMILY_SUV: "Family SUV",
  PREMIUM_VAN: "Premium Van",
};

const ORDER: VehicleClass[] = ["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"];
const HOURS = [1, 2, 3, 4, 5, 6];
const PLACEHOLDER = "–,–––";

// The overdue hour ladder (BR2). Every total is the server's; this only formats.
// While loading the same slots show as unlit dashes (no layout shift).
export function Ladder({ rates }: { rates: RateCard | undefined }) {
  const [lit, setLit] = useState(false);
  const ready = rates !== undefined;
  useEffect(() => {
    // Light the numerals one frame after they are in the page so they animate.
    const id = requestAnimationFrame(() => setLit(ready));
    return () => cancelAnimationFrame(id);
  }, [ready]);

  const rows: {
    key: VehicleClass;
    totals: (string | undefined)[];
  }[] = ORDER.map((key) => {
    const found = rates?.classes.find((c) => c.vehicle_class === key);
    return {
      key,
      totals: HOURS.map((h) => {
        const rung = found?.overdue_ladder.find((r) => r.hours === h);
        return rung ? formatPeso(rung.total) : undefined;
      }),
    };
  });

  return (
    <ol className="ladder" aria-label="Late return charge by class and hour">
      {rows.map(({ key, totals }) => (
        <li key={key} className="ladder-row">
          <div className="ladder-label">
            <Car vehicleClass={key} />
            <span>{CLASS_NAME[key]}</span>
          </div>
          <ol className="rungs">
            {HOURS.map((h, i) => (
              <li key={h} className="rung">
                <span className="rung-hour">
                  {h === 1 ? "Hour 1" : `${h} hours`}
                </span>
                <LitNumeral
                  text={totals[i] ?? PLACEHOLDER}
                  lit={lit && totals[i] !== undefined}
                  size="board"
                />
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  );
}
