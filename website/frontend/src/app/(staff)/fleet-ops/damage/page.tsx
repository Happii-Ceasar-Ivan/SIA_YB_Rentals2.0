import type { Metadata } from "next";
import { DamageGapScreen } from "@/components/fleet-ops/DamageGapScreen";

export const metadata: Metadata = {
  title: "Damage reports",
  robots: { index: false, follow: false },
};

export default function DamagePage() {
  return <DamageGapScreen />;
}
