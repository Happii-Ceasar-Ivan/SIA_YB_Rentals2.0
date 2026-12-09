import type { ReactNode } from "react";
import { StaffShell } from "@/components/staff/StaffShell";
import "@/components/staff/staff.css";

export default function FleetOpsLayout({ children }: { children: ReactNode }) {
  return (
    <StaffShell nextPath="/fleet-ops/vehicles" roles={["fleet_admin"]}>
      {children}
    </StaffShell>
  );
}
