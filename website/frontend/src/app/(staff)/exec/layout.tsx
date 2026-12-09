import type { ReactNode } from "react";
import { StaffShell } from "@/components/staff/StaffShell";
import "@/components/staff/staff.css";

export default function ExecLayout({ children }: { children: ReactNode }) {
  return (
    <StaffShell nextPath="/exec" roles={["owner_admin"]}>
      {children}
    </StaffShell>
  );
}
