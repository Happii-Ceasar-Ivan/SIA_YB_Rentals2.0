import type { Metadata } from "next";
import { DamageReportsScreen } from "@/components/fleet-ops/DamageReportsScreen";

export const metadata: Metadata = {
  title: "Damage reports",
  robots: { index: false, follow: false },
};

export default function DamagePage() {
  return <DamageReportsScreen />;
}
