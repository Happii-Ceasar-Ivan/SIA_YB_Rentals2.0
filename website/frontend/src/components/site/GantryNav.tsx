"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NAV_LINKS } from "./nav-links";
import "./site.css";

// Under 960px the links sit behind the Menu button from the first paint.
// Without JS, SiteGantry's <noscript> style shows them and hides the button.
export function GantryNav() {
  const pathname = usePathname();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === pathname; // a route change closes the menu
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpenAt(null);
      button.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <nav
      className="gantry-nav"
      aria-label="Main"
      data-open={open ? "" : undefined}
    >
      <button
        ref={button}
        type="button"
        className="gantry-menu"
        aria-expanded={open}
        aria-controls="gantry-links"
        onClick={() => setOpenAt(open ? null : pathname)}
      >
        Menu
      </button>
      <ul id="gantry-links" className="gantry-links">
        {NAV_LINKS.map(({ href, label }) => {
          const current = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                onClick={() => setOpenAt(null)}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
