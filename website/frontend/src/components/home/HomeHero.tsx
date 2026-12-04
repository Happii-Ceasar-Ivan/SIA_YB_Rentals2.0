"use client";

import { useBranches, useRateCard } from "@/components/site/data";
import { Pylon } from "./Pylon";
import { RoadSide } from "./RoadSide";

// First screen: pylon column (rates + search) and the road side. One fetch each.
export function HomeHero() {
  const rates = useRateCard();
  const branches = useBranches();
  return (
    <section className="hm-hero">
      <Pylon rates={rates} branches={branches} />
      <RoadSide rates={rates} branches={branches} />
    </section>
  );
}
