"use client";

import { useRef } from "react";
import { gsap, useMotion } from "@/components/motion/motion";
import { useBranches, useRateCard } from "@/components/site/data";
import { Pylon } from "./Pylon";
import { RoadSide } from "./RoadSide";

// First screen: pylon column (rates + search) and the road side. One fetch each.
// Entrance: the pylon panels stack in top to bottom, then the branch plates
// swing in like hanging signs. Transform only, so the h1 and the rate numerals
// are visible from the first paint (LCP) and nothing shifts (CLS).
export function HomeHero() {
  const rates = useRateCard();
  const branches = useBranches();
  const hero = useRef<HTMLElement>(null);

  useMotion(hero, () => {
    const panels = hero.current?.querySelectorAll(".hm-pylon .hm-enter");
    if (!panels?.length) return;
    gsap.from(panels, {
      y: -18,
      duration: 0.6,
      ease: "power2.out",
      stagger: 0.07,
      clearProps: "transform",
    });
  });

  // The plates arrive with the branch list, so this runs when it is ready.
  const plates = branches.status === "ready";
  useMotion(hero, () => {
    if (!plates) return;
    // Animate the <li>, not the link: the link has its own hover transform.
    const items = Array.from(
      hero.current?.querySelectorAll<HTMLElement>("a.hm-plate") ?? [],
    ).map((a) => a.parentElement!);
    if (!items.length) return;
    gsap.from(items, {
      rotateX: -70,
      rotate: -2,
      transformOrigin: "50% 0%",
      transformPerspective: 700,
      duration: 0.8,
      ease: "back.out(1.4)",
      stagger: 0.12,
      delay: 0.35,
      clearProps: "transform",
    });
  }, [plates]);

  return (
    <section ref={hero} className="hm-hero">
      <Pylon rates={rates} branches={branches} />
      <RoadSide rates={rates} branches={branches} />
    </section>
  );
}
