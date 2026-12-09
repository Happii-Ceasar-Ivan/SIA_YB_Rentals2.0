import type { Metadata } from "next";
import { VehicleEditScreen } from "@/components/fleet-ops/VehicleEditScreen";

export const metadata: Metadata = {
  title: "Vehicle",
  robots: { index: false, follow: false },
};

export default async function VehiclePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <VehicleEditScreen vehicleId={(await params).id} />;
}
