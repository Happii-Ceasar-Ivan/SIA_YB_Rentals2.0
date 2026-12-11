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

type NavItem = { href: string; label: string };

// Each staff role's own links. The first one is that role's home (the brand link).
const NAV: Record<Exclude<Role, "customer">, NavItem[]> = {
  branch_staff: [
    { href: "/desk", label: "Today" },
    { href: "/desk/find", label: "Find booking" },
    { href: "/desk/licences", label: "Licence queue" },
  ],
  fleet_admin: [
    { href: "/fleet-ops/vehicles", label: "Vehicles" },
    { href: "/fleet-ops/pms", label: "PMS" },
    { href: "/fleet-ops/damage", label: "Damage" },
  ],
  owner_admin: [
    { href: "/exec", label: "Dashboard" },
    { href: "/exec/rates", label: "Rates" },
  ],
  it_admin: [
    { href: "/admin/users", label: "Users" },
    { href: "/admin/audit", label: "Audit" },
    { href: "/admin/dlq", label: "Dead letters" },
    { href: "/admin/rates", label: "Rates" },
  ],
};

// The branch "Today" link also covers the release and return pages; "Licence queue" does not.
function isCurrent(role: Role, href: string, pathname: string): boolean {
  if (role === "branch_staff" && href === "/desk")
    return (
      pathname === "/desk" ||
      pathname.startsWith("/desk/release/") ||
      pathname.startsWith("/desk/return/")
    );
  // Dashboard is only /exec itself, so it does not light up on /exec/rates.
  if (role === "owner_admin" && href === "/exec") return pathname === "/exec";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function StaffShell({
  children,
  nextPath = "/staff",
  branchOnly = false,
  roles,
}: {
  children: React.ReactNode;
  nextPath?: string;
  /** Same as roles={["branch_staff"]}. */
  branchOnly?: boolean;
  /** Only these roles may enter; any other staff role goes to /staff. */
  roles?: readonly Role[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, user, signOut } = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const isStaff = user !== null && STAFF_ROLES.includes(user.role);
  const allowed: readonly Role[] | undefined =
    roles ?? (branchOnly ? ["branch_staff"] : undefined);
  const roleDenied =
    allowed !== undefined && (!user || !allowed.includes(user.role));

  useEffect(() => {
    if (status === "anonymous" && !signingOut)
      router.replace(`/login?next=${encodeURIComponent(nextPath)}`);
    else if (status === "authenticated" && user?.role === "customer")
      router.replace("/account/bookings");
    else if (status === "authenticated" && roleDenied) router.replace("/staff");
  }, [nextPath, roleDenied, router, signingOut, status, user?.role]);

  if (status !== "authenticated" || !isStaff || roleDenied) {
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

  const role = user.role;
  const nav = role === "customer" ? [] : NAV[role];

  return (
    <div className="staff-shell on-dark">
      <header className="staff-header">
        <Link className="staff-brand" href={nav[0]?.href ?? "/staff"}>
          YB Rental <span>Staff</span>
        </Link>
        <nav aria-label="Staff">
          {nav.map((item) => (
            <Link
              aria-current={
                isCurrent(role, item.href, pathname) ? "page" : undefined
              }
              href={item.href}
              key={item.href}
            >
              {item.label}
            </Link>
          ))}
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
