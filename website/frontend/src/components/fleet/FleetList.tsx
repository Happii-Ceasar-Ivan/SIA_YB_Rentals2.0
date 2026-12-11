"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { gsap, ScrollTrigger, useMotion } from "@/components/motion/motion";
import { CLASS_NAME } from "@/components/home/classes";
import { Car } from "@/components/site/Car";
import { LitNumeral } from "@/components/site/LitNumeral";
import { LoadProblem } from "@/components/site/LoadProblem";
import { RATES_ERROR, useRateCard } from "@/components/site/data";
import { formatPeso } from "@/components/site/format";
import { ClassViewer } from "@/components/viewer/ClassViewer";
import type { RateCard } from "@/api";
import "./fleet.css";

type ClassRate = RateCard["classes"][number];

const TRANSMISSION: Record<string, string> = {
  AUTOMATIC: "Automatic",
  MANUAL: "manual",
};

function transmissionText(list: ClassRate["transmissions"]): string {
  return list
    .map((t) => TRANSMISSION[t])
    .join(" or ")
    .replace(/^./, (c) => c.toUpperCase());
}

// "2026-12-01" -> "1 Dec 2026". Formatting only, no time zone shift.
function formatEffective(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  })
    .format(new Date(`${iso}T00:00:00Z`))
    .replace("Sept", "Sep");
}

function useLit(ready: boolean): boolean {
  const [lit, setLit] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const id = requestAnimationFrame(() => setLit(true));
    return () => cancelAnimationFrame(id);
  }, [ready]);
  return lit;
}

function Foot({ effective }: { effective?: string }) {
  return (
    <div className="fleet-foot">
      <p>
        {effective ? `Rates from ${effective}. ` : ""}
        <Link href="/rates" className="fleet-rates-link">
          Rates and policies
        </Link>
      </p>
      <Link href="/#search" className="fleet-cta">
        Find a car
      </Link>
    </div>
  );
}

function ClassBlock({ item, lit }: { item: ClassRate; lit: boolean }) {
  const { vehicle_class: vc } = item;
  const [open, setOpen] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  return (
    <article className="fleet-class" aria-labelledby={`fleet-${vc}`}>
      <div className="fleet-class-info">
        <Car vehicleClass={vc} tone="light" />
        <div>
          <h2 id={`fleet-${vc}`}>{CLASS_NAME[vc]}</h2>
          <p className="fleet-model">{item.model}</p>
        </div>
        <dl className="fleet-facts">
          <div>
            <dt>Seats</dt>
            <dd>{item.seats}</dd>
          </div>
          <div>
            <dt>Transmission</dt>
            <dd>{transmissionText(item.transmissions)}</dd>
          </div>
        </dl>
        <button
          ref={expand}
          type="button"
          className="fleet-expand"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          Expand <span className="fleet-sr">3D view of {CLASS_NAME[vc]}</span>
        </button>
        {open && (
          <ClassViewer
            vehicleClass={vc}
            opener={expand}
            onClose={() => setOpen(false)}
          />
        )}
      </div>
      <div className="fleet-price">
        <div className="fleet-rate">
          <LitNumeral text={formatPeso(item.daily_rate)} lit={lit} />
          <span className="fleet-unit">PHP / day</span>
        </div>
        <p className="fleet-late">
          PHP{" "}
          <LitNumeral
            text={formatPeso(item.overdue_hourly_rate)}
            lit={lit}
            size="board"
          />{" "}
          per started hour late
        </p>
      </div>
    </article>
  );
}

function Placeholder() {
  return (
    <div className="fleet-class" aria-hidden="true">
      <div className="fleet-class-info">
        <span className="fleet-bar fleet-bar-short" />
        <span className="fleet-bar" />
      </div>
      <div className="fleet-price">
        <div className="fleet-rate">
          <LitNumeral text="–,–––" lit={false} />
        </div>
      </div>
    </div>
  );
}

export function FleetList() {
  const rates = useRateCard();
  const lit = useLit(rates.status === "ready");
  const body = useRef<HTMLDivElement>(null);
  const ready = rates.status === "ready";

  // Each class block rises in as it scrolls into view, its car rolling in from
  // the left; the price panel only rides along, so the lit numerals stay the
  // focus. Blocks already on the first screen move only (no fade), so nothing
  // waits on opacity for LCP.
  useMotion(body, () => {
    const blocks = gsap.utils.toArray<HTMLElement>(
      body.current?.querySelectorAll("article.fleet-class") ?? [],
    );
    if (!ready || !blocks.length) return;
    const fold = window.innerHeight * 0.88;
    blocks.forEach((b) => {
      const below = b.getBoundingClientRect().top > fold;
      gsap.set(b, below ? { y: 36, opacity: 0 } : { y: 24 });
    });
    ScrollTrigger.batch(blocks, {
      start: "top 88%",
      once: true,
      onEnter: (batch) => {
        gsap.to(batch, {
          y: 0,
          opacity: 1,
          duration: 0.7,
          ease: "power2.out",
          stagger: 0.12,
          clearProps: "transform,opacity",
        });
        batch.forEach((b, i) =>
          gsap.fromTo(
            b.querySelector(".car"),
            { x: -120 },
            {
              x: 0,
              duration: 0.9,
              ease: "power3.out",
              delay: 0.15 + i * 0.12,
              clearProps: "transform",
            },
          ),
        );
      },
    });
  }, [ready]);

  if (rates.status === "error") {
    return (
      <div className="fleet-body">
        <div className="fleet-class">
          <div className="fleet-price" style={{ gridColumn: "1 / -1" }}>
            <LoadProblem message={RATES_ERROR} onRetry={rates.retry} />
          </div>
        </div>
        <Foot />
      </div>
    );
  }

  return (
    <div
      ref={body}
      className="fleet-body"
      aria-busy={rates.status === "loading"}
    >
      {rates.status === "ready" ? (
        rates.data.classes.map((c) => (
          <ClassBlock key={c.vehicle_class} item={c} lit={lit} />
        ))
      ) : (
        <>
          <p role="status" className="fleet-sr">
            Loading rates
          </p>
          <Placeholder />
          <Placeholder />
          <Placeholder />
        </>
      )}
      <Foot
        effective={
          rates.status === "ready"
            ? formatEffective(rates.data.effective_from)
            : undefined
        }
      />
    </div>
  );
}
