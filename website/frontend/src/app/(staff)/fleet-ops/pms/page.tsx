import type { Metadata } from "next";
import { PmsBoardScreen } from "@/components/fleet-ops/PmsBoardScreen";

export const metadata: Metadata = {
  title: "PMS board",
  robots: { index: false, follow: false },
};

export default function PmsBoardPage() {
  return <PmsBoardScreen />;
}
