"use client";

// D-20: GSAP core + ScrollTrigger on marketing pages only (never app screens).
// Import this module only from marketing components so GSAP stays out of
// other routes' bundles. No ScrollSmoother, no smooth-scroll library.
import { useGSAP } from "@gsap/react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { RefObject } from "react";

gsap.registerPlugin(ScrollTrigger, useGSAP);

export { gsap, ScrollTrigger };

/** Motion runs only for visitors who have not asked for reduced motion. */
export const MOTION_OK = "(prefers-reduced-motion: no-preference)";

/**
 * Runs `setup` inside `scope` when motion is allowed. Everything it creates
 * (tweens, ScrollTriggers) is reverted when the preference changes or the
 * component unmounts. Content must be fully visible without this running:
 * no JS, reduced motion, or a failed load all show the static page.
 * Never animate the opacity of the first screen's largest text (LCP).
 */
export function useMotion(
  scope: RefObject<HTMLElement | null>,
  setup: () => void,
  dependencies: unknown[] = [],
) {
  useGSAP(
    () => {
      if (typeof window === "undefined" || !window.matchMedia) return;
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        setup();
      });
      return () => mm.revert();
    },
    { scope, dependencies },
  );
}
