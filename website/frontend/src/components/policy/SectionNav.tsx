"use client";

import type { MouseEvent } from "react";
import { useScrollSpy } from "./useScrollSpy";
import "./policy.css";

export type NavItem = { id: string; label: string };

// In-page section navigation with the current section marked
// (aria-current="true" plus an underline, so colour is never the only cue).
//   "rail": sticky list on desktop, a horizontal jump-link row on phones.
//   "toc":  numbered sticky table of contents on desktop, a collapsible
//           "On this page" details on phones (one DOM, CSS decides).
export function SectionNav({
  items,
  variant,
}: {
  items: readonly NavItem[];
  variant: "rail" | "toc";
}) {
  const active = useScrollSpy(items.map((i) => i.id));

  const links = items.map((item, i) => (
    <li key={item.id}>
      <a
        href={`#${item.id}`}
        aria-current={active === item.id ? "true" : undefined}
        onClick={closeToc}
      >
        {variant === "toc" && (
          <span className="sec-no" aria-hidden="true">
            {String(i + 1).padStart(2, "0")}
          </span>
        )}
        {item.label}
      </a>
    </li>
  ));

  if (variant === "rail") {
    return (
      <nav aria-label="Sections on this page" className="sec-nav sec-rail">
        <ul>{links}</ul>
      </nav>
    );
  }

  return (
    <nav aria-label="On this page" className="sec-nav sec-toc">
      <details>
        <summary>On this page</summary>
        <div className="toc-inner">
          <p className="toc-label" aria-hidden="true">
            On this page
          </p>
          <ol>{links}</ol>
        </div>
      </details>
    </nav>
  );
}

// On a phone the list folds away again once a link is chosen.
function closeToc(e: MouseEvent<HTMLAnchorElement>) {
  e.currentTarget.closest("details")?.removeAttribute("open");
}
