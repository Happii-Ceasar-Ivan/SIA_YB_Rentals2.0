"use client";

import Link from "next/link";
import { useRef } from "react";
import { Car } from "@/components/site/Car";
import { gsap, useMotion } from "@/components/motion/motion";
import { CLASS_NAME, CLASS_ORDER } from "./classes";

const STACKED = "(max-width: 960px)";
const DRIVE = 0.9; // seconds one car takes to arrive
const GAP = 0.3; // seconds between cars

// The dealt moment: the cars drive in once as a convoy (rightmost first), when the strip
// scrolls into view; each settles on its springs, and the amber lane line
// streams past while they drive, then stops. A one-shot (not scrubbed): it
// reads as an event and does not depend on scroll speed. With motion off
// everything is simply at rest, fully visible.
export function RoadStrip() {
  const strip = useRef<HTMLElement>(null);

  useMotion(strip, () => {
    const root = strip.current;
    if (!root) return;
    const figures = gsap.utils.toArray<HTMLElement>(
      root.querySelectorAll(".hm-lane figure"),
    );
    const tarmac = root.querySelector(".hm-tarmac");
    // Each car starts just past the left edge of the screen (its own distance),
    // so a convoy enters from one place and nobody passes through anybody.
    const offscreen = (el: HTMLElement) =>
      -Math.ceil(el.getBoundingClientRect().right + 24);

    const drive = (tl: gsap.core.Timeline, figure: HTMLElement, at: number) => {
      const car = figure.querySelector(".car");
      tl.fromTo(
        figure,
        { x: offscreen(figure) },
        { x: 0, duration: DRIVE, ease: "power3.out", clearProps: "transform" },
        at,
      );
      // Suspension settle: dip a few px as it stops, spring back.
      tl.to(car, { y: 3, duration: 0.12, ease: "power1.out" }, at + DRIVE - 0.1)
        .to(car, { y: 0, duration: 0.4, ease: "back.out(3)" }, ">")
        .set(car, { clearProps: "transform" });
    };

    // Dashes shift left (the road passes under the cars) and ease to a stop.
    const lane = (tl: gsap.core.Timeline, length: number) => {
      if (!tarmac) return;
      tl.fromTo(
        tarmac,
        { "--lane-shift": "0px" },
        { "--lane-shift": "-360px", duration: length, ease: "power2.out" },
        0,
      );
    };

    if (window.matchMedia(STACKED).matches) {
      // One column: each car drives in as its own row arrives.
      figures.forEach((figure) => {
        const tl = gsap.timeline({
          scrollTrigger: { trigger: figure, start: "top 92%", once: true },
        });
        drive(tl, figure, 0);
      });
      if (tarmac) {
        const tl = gsap.timeline({
          scrollTrigger: { trigger: tarmac, start: "top 98%", once: true },
        });
        lane(tl, DRIVE + 0.4);
      }
      return;
    }

    const tl = gsap.timeline({
      scrollTrigger: { trigger: root, start: "top 85%", once: true },
    });
    // Convoy: the rightmost car leads, so the cars behind never cross it.
    [...figures].reverse().forEach((figure, i) => drive(tl, figure, i * GAP));
    lane(tl, (figures.length - 1) * GAP + DRIVE);
  });

  return (
    <section ref={strip} className="hm-strip on-dark" aria-label="The fleet">
      <div className="hm-lane">
        {CLASS_ORDER.map((cls) => (
          <figure key={cls}>
            <Car vehicleClass={cls} />
            <figcaption>{CLASS_NAME[cls]}</figcaption>
          </figure>
        ))}
      </div>
      <div className="hm-tarmac" aria-hidden="true" />
      <p className="hm-strip-cta">
        <Link href="/fleet" className="hm-strip-link">
          See the fleet
        </Link>
      </p>
    </section>
  );
}
