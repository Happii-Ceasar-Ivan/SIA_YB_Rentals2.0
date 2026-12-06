"use client";

import { useRef, useState } from "react";
import { gsap, useMotion } from "@/components/motion/motion";
import { LoadProblem } from "@/components/site/LoadProblem";
import { BRANCHES_ERROR, useBranches } from "@/components/site/data";
import { branchLabel } from "@/components/site/branch-labels";
import type { Branch } from "@/api";
import "./branches.css";

const OSM = "https://www.openstreetmap.org";

function embedUrl({ lat, lng }: Branch): string {
  const bbox = [lng - 0.006, lat - 0.004, lng + 0.006, lat + 0.004]
    .map((n) => n.toFixed(5))
    .join(",");
  return `${OSM}/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lng}`;
}

function BranchBlock({ branch }: { branch: Branch }) {
  // The OSM embed loads only on request: it is heavy (about 1 s of script on a
  // phone) and nothing is sent to openstreetmap.org until the visitor asks.
  const [showMap, setShowMap] = useState(false);
  const label = branchLabel(branch.code);
  const headingId = `branch-${branch.code}`;
  return (
    <article className="branch" aria-labelledby={headingId}>
      <div className="branch-info">
        <div>
          <h2 id={headingId} className="branch-plate">
            {label}
          </h2>
          {label !== branch.name && <p className="branch-api">{branch.name}</p>}
        </div>
        <dl className="branch-facts">
          <div>
            <dt>Address</dt>
            <dd>
              {branch.address}, {branch.district}
            </dd>
          </div>
          <div>
            <dt>Hours</dt>
            <dd>{branch.hours}</dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>
              <a href={`tel:${branch.phone.replace(/[^+\d]/g, "")}`}>
                {branch.phone}
              </a>
            </dd>
          </div>
        </dl>
      </div>
      <div className="branch-map">
        <div className="branch-map-frame">
          {showMap ? (
            <iframe
              src={embedUrl(branch)}
              title={`Map of ${label}`}
              referrerPolicy="no-referrer"
            />
          ) : (
            <button
              type="button"
              className="branch-map-show"
              onClick={() => setShowMap(true)}
            >
              Show map of {label}
            </button>
          )}
        </div>
        <p className="branch-map-links">
          <a
            className="branch-map-open"
            href={`${OSM}/?mlat=${branch.lat}&mlon=${branch.lng}#map=17/${branch.lat}/${branch.lng}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open map in OpenStreetMap (opens in a new tab)
          </a>
          <a
            href={`${OSM}/copyright`}
            target="_blank"
            rel="noopener noreferrer"
          >
            © OpenStreetMap contributors{" "}
            <span className="branch-sr">(opens in a new tab)</span>
          </a>
        </p>
      </div>
    </article>
  );
}

function Placeholder() {
  return (
    <div className="branch" aria-hidden="true">
      <div className="branch-info">
        <span className="branch-bar branch-bar-short" />
        <span className="branch-bar" />
        <span className="branch-bar branch-bar-short" />
      </div>
      <div className="branch-map">
        <div className="branch-map-frame" />
      </div>
    </div>
  );
}

export function BranchList() {
  const branches = useBranches();
  const body = useRef<HTMLDivElement>(null);
  const ready = branches.status === "ready";

  // Each green plate swings in like a hanging road sign as its branch scrolls
  // into view. Transform only; the maps are not touched.
  useMotion(body, () => {
    if (!ready) return;
    gsap.utils
      .toArray<HTMLElement>(
        body.current?.querySelectorAll("article.branch") ?? [],
      )
      .forEach((branch) => {
        gsap.from(branch.querySelector(".branch-plate"), {
          rotateX: -75,
          rotate: -3,
          transformOrigin: "50% 0%",
          transformPerspective: 700,
          duration: 0.8,
          ease: "back.out(1.4)",
          clearProps: "transform",
          scrollTrigger: { trigger: branch, start: "top 85%", once: true },
        });
      });
  }, [ready]);

  if (branches.status === "error") {
    return (
      <div className="branches-body">
        <div className="branches-problem">
          <LoadProblem message={BRANCHES_ERROR} onRetry={branches.retry} />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={body}
      className="branches-body"
      aria-busy={branches.status === "loading"}
    >
      {branches.status === "ready" ? (
        branches.data.map((b) => <BranchBlock key={b.code} branch={b} />)
      ) : (
        <>
          <Placeholder />
          <Placeholder />
          <Placeholder />
        </>
      )}
    </div>
  );
}
