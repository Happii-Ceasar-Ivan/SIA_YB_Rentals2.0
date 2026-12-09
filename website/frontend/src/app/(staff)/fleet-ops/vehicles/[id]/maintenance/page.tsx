import type { Metadata } from "next";
import { MaintenanceScreen } from "@/components/fleet-ops/MaintenanceScreen";

export const metadata: Metadata = {
  title: "PMS history",
  robots: { index: false, follow: false },
};

export default async function MaintenancePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <MaintenanceScreen vehicleId={(await params).id} />;
}
