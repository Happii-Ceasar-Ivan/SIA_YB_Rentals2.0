import type { Metadata } from "next";
import { AdminRatesScreen } from "@/components/admin/AdminRatesScreen";

export const metadata: Metadata = {
  title: "Rates",
  robots: { index: false, follow: false },
};

export default function ExecRatesPage() {
  return <AdminRatesScreen />;
}
