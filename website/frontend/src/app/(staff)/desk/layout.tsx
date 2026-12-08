import type { ReactNode } from "react";
import { StaffShell } from "@/components/staff/StaffShell";
import "@/components/staff/staff.css";

export default function DeskLayout({ children }: { children: ReactNode }) {
  return (
    <StaffShell nextPath="/desk" branchOnly>
      {children}
    </StaffShell>
  );
}
