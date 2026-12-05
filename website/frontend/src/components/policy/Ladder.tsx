"use client";

import { useEffect, useRef, useState } from "react";
import type { RateCard, VehicleClass } from "@/api";
import {
  MOTION_OK,
  ScrollTrigger,
  gsap,
  useMotion,
} from "@/components/motion/motion";
import { Car } from "@/components/site/Car";
import { LitNumeral } from "@/components/site/LitNumeral";
import { formatPeso } from "@/components/site/format";
import { useLit } from "./useLit";
import "./policy.css";

export const CLASS_NAME: Record<VehicleClass, string> = {
  ECONOMY_SEDAN: "Economy Sedan",
  FAMILY_SUV: "Family SUV",
  PREMIUM_VAN: "Premium Van",
};

const ORDER: VehicleClass[] = ["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"];
const HOURS = [1, 2, 3, 4, 5, 6];
const PLACEHOLDER = "–,–––";
const STEP_SECONDS = 0.34;

// The overdue hour ladder (BR2). Every total is the server's; this only formats.
// While loading the same slots show as unlit dashes (no layout shift).
// With motion allowed, the rungs stay unlit until the ladder scrolls into
// view, then light hour by hour. Without motion (or without JS) they light
// as soon as the numbers arrive.
export function Ladder({ rates }: { rates: RateCard | undefined }) {
  const ready = useLit(rates !== undefined);
  const [armed, setArmed] = useState(false);
  const [hour, setHour] = useState(0);
  const ref = useRef<HTMLOListElement>(null);
  const tween = useRef<gsap.core.Tween | null>(null);

  useMotion(ref, () => {
    const el = ref.current;
    if (!el) return;
    setArmed(true);
    const progress = { h: 0 };
    ScrollTrigger.create({
      trigger: el,
      start: "top 85%",
      once: true,
      onEnter: () => {
        tween.current = gsap.to(progress, {
          h: HOURS.length,
          duration: HOURS.length * STEP_SECONDS,
          ease: "none",
          onUpdate: () => setHour(Math.ceil(progress.h)),
        });
      },
    });
  });

  useEffect(() => {
    // If the visitor switches to reduced motion mid-visit, light everything.
    const mq = window.matchMedia?.(MOTION_OK);
    const onChange = () => {
      if (mq && !mq.matches) setArmed(false);
    };
    mq?.addEventListener("change", onChange);
    return () => {
      mq?.removeEventListener("change", onChange);
      tween.current?.kill();
    };
  }, []);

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
    <ol
      ref={ref}
      className="ladder"
      aria-label="Late return charge by class and hour"
    >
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
                  lit={
                    ready && totals[i] !== undefined && (!armed || h <= hour)
                  }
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
