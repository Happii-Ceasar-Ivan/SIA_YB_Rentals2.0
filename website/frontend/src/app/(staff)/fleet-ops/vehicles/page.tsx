import type { Metadata } from "next";
import { VehiclesScreen } from "@/components/fleet-ops/VehiclesScreen";

export const metadata: Metadata = {
  title: "Vehicles",
  robots: { index: false, follow: false },
};

export default function VehiclesPage() {
  return <VehiclesScreen />;
}
