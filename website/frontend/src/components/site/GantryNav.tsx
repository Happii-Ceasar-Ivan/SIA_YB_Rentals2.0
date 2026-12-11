"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NAV_LINKS } from "./nav-links";
import { useSession } from "@/api/session/useSession";
import { useRouter } from "next/navigation";
import "./site.css";

// Under 960px the links sit behind the Menu button from the first paint.
// Without JS, SiteGantry's <noscript> style shows them and hides the button.
export function GantryNav() {
  const pathname = usePathname();
  const router = useRouter();
  const { status, user, signOut } = useSession();
  const [signOutError, setSignOutError] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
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

  // A click or tap anywhere outside the nav closes the open menu.
  const nav = useRef<HTMLElement>(null);
  async function logOut() {
    setSigningOut(true);
    setSignOutError(false);
    try {
      await signOut();
      router.replace("/login");
    } catch {
      setSignOutError(true);
    } finally {
      setSigningOut(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!nav.current?.contains(e.target as Node)) setOpenAt(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <nav
      ref={nav}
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
      {status === "unknown" && (
        <span className="gantry-session-status" role="status">
          Checking session…
        </span>
      )}
      {status === "anonymous" && (
        <Link
          className="gantry-login"
          href="/login"
          aria-current={pathname === "/login" ? "page" : undefined}
        >
          Log in
        </Link>
      )}
      {status === "authenticated" && user?.role === "customer" && (
        <>
          <Link className="gantry-login gantry-login--quiet" href="/account">
            Account
          </Link>
          <button
            className="gantry-logout"
            type="button"
            disabled={signingOut}
            onClick={() => void logOut()}
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </>
      )}
      {status === "authenticated" && user?.role !== "customer" && (
        <Link className="gantry-login gantry-login--quiet" href="/staff">
          Staff workspace
        </Link>
      )}
      {signOutError && (
        <div className="gantry-session-error" role="alert">
          <span>We couldn&apos;t confirm sign-out.</span>
          <button
            className="gantry-logout"
            type="button"
            disabled={signingOut}
            onClick={() => void logOut()}
          >
            Try again
          </button>
        </div>
      )}
    </nav>
  );
}
