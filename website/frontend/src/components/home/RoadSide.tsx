import Link from "next/link";
import type { Branch, RateCard } from "@/api";
import { branchLabel } from "@/components/site/branch-labels";
import type { Loaded } from "@/components/site/data";
import { formatPeso } from "@/components/site/format";

// The road side: h1, one paragraph with the starting price, the branch plates.
export function RoadSide({
  rates,
  branches,
}: {
  rates: Loaded<RateCard>;
  branches: Loaded<Branch[]>;
}) {
  const sedan =
    rates.status === "ready"
      ? rates.data.classes.find((c) => c.vehicle_class === "ECONOMY_SEDAN")
      : undefined;
  return (
    <div className="hm-road">
      <h1>Rent a car by the day in Metro Manila</h1>
      <p>
        YB Rental rents a sedan, a family SUV or a van, picked up and returned
        at our branches in Quezon City, Makati and NAIA Terminal 3.
        {sedan && ` Daily rates start at PHP ${formatPeso(sedan.daily_rate)}.`}
      </p>
      <ul className="hm-plates" aria-label="Branches">
        {branches.status === "ready"
          ? branches.data.map((b) => (
              <li key={b.code}>
                <Link href={`/branches#branch-${b.code}`} className="hm-plate">
                  <span className="hm-plate-name">{branchLabel(b.code)}</span>
                  <span className="hm-plate-district">{b.district}</span>
                  <span className="hm-plate-go">See this branch&nbsp;→</span>
                </Link>
              </li>
            ))
          : [0, 1, 2].map((i) => (
              <li
                key={i}
                className="hm-plate hm-plate-wait"
                aria-hidden="true"
              />
            ))}
      </ul>
    </div>
  );
}
