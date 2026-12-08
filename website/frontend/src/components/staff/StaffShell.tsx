"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Role } from "@/api";
import { useSession } from "@/api/session/useSession";

const STAFF_ROLES: readonly Role[] = [
  "branch_staff",
  "fleet_admin",
  "owner_admin",
  "it_admin",
] as const;

export function StaffShell({
  children,
  nextPath = "/staff",
  branchOnly = false,
}: {
  children: React.ReactNode;
  nextPath?: string;
  branchOnly?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, user, signOut } = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const isStaff = user !== null && STAFF_ROLES.includes(user.role);
  const branchDenied = branchOnly && user?.role !== "branch_staff";

  useEffect(() => {
    if (status === "anonymous" && !signingOut)
      router.replace(`/login?next=${encodeURIComponent(nextPath)}`);
    else if (status === "authenticated" && user?.role === "customer")
      router.replace("/account/bookings");
    else if (status === "authenticated" && branchDenied)
      router.replace("/staff");
  }, [branchDenied, nextPath, router, signingOut, status, user?.role]);

  if (status !== "authenticated" || !isStaff || branchDenied) {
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
        <Link
          className="staff-brand"
          href={user.role === "branch_staff" ? "/desk" : "/staff"}
        >
          YB Rental <span>Staff</span>
        </Link>
        <nav aria-label="Staff">
          {user.role === "branch_staff" ? (
            <>
              <Link
                aria-current={
                  pathname === "/desk" ||
                  pathname.startsWith("/desk/release/") ||
                  pathname.startsWith("/desk/return/")
                    ? "page"
                    : undefined
                }
                href="/desk"
              >
                Today
              </Link>
              <Link
                aria-current={
                  pathname.startsWith("/desk/licences") ? "page" : undefined
                }
                href="/desk/licences"
              >
                Licence queue
              </Link>
            </>
          ) : (
            <Link
              aria-current={pathname === "/staff" ? "page" : undefined}
              href="/staff"
            >
              Staff home
            </Link>
          )}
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
