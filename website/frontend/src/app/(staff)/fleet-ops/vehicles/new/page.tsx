import type { Metadata } from "next";
import { VehicleCreateScreen } from "@/components/fleet-ops/VehicleCreateScreen";

export const metadata: Metadata = {
  title: "Add vehicle",
  robots: { index: false, follow: false },
};

export default function NewVehiclePage() {
  return <VehicleCreateScreen />;
}
