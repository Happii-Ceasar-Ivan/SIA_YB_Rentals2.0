import type { ReactNode } from "react";
import { AdminNav } from "@/components/admin/AdminNav";
import { StaffShell } from "@/components/staff/StaffShell";
import "@/components/staff/staff.css";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <StaffShell nextPath="/admin/users" roles={["it_admin"]}>
      <AdminNav />
      {children}
    </StaffShell>
  );
}
