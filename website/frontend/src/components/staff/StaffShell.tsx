"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Role } from "@/api";
import { useSession } from "@/api/session/useSession";

const STAFF_ROLES: readonly Role[] = [
  "branch_staff",
  "fleet_admin",
  "owner_admin",
  "it_admin",
] as const;

export function StaffShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { status, user, signOut } = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const isStaff = user !== null && STAFF_ROLES.includes(user.role);

  useEffect(() => {
    if (status === "anonymous" && !signingOut)
      router.replace("/login?next=%2Fstaff");
    else if (status === "authenticated" && user?.role === "customer")
      router.replace("/account/bookings");
  }, [router, signingOut, status, user?.role]);

  if (status !== "authenticated" || !isStaff) {
    return (
      <p className="staff-check" role="status">
        Checking staff access
      </p>
    );
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } catch {
      // signOut clears the local session even when the API request fails.
    } finally {
      router.replace("/login");
    }
  }

  return (
    <div className="staff-shell">
      <header className="staff-header">
        <Link className="staff-brand" href="/staff">
          YB Rental <span>Staff</span>
        </Link>
        <nav aria-label="Staff">
          <Link aria-current="page" href="/staff">
            Staff home
          </Link>
          <button
            className="staff-signout"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            type="button"
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </nav>
        <p className="staff-identity">
          <span>{user.name || "Staff account"}</span>
          {user.branch && <span>{user.branch}</span>}
        </p>
      </header>
      <main className="staff-content">{children}</main>
    </div>
  );
}
