"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import "./admin.css";

const LINKS = [
  { href: "/admin/users", label: "Staff accounts" },
  { href: "/admin/audit", label: "Audit log" },
  { href: "/admin/dlq", label: "Dead letters" },
  { href: "/admin/rates", label: "Rate card" },
] as const;

export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="IT admin" className="admin-nav">
      {LINKS.map((link) => (
        <Link
          aria-current={pathname?.startsWith(link.href) ? "page" : undefined}
          href={link.href}
          key={link.href}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
