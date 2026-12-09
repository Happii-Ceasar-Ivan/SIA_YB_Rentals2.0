import type { Metadata } from "next";
import { ExecDashboard } from "@/components/exec/ExecDashboard";

export const metadata: Metadata = {
  title: "Executive dashboard",
  robots: { index: false, follow: false },
};

export default function ExecPage() {
  return <ExecDashboard />;
}
