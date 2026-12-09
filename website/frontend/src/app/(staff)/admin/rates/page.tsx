import type { Metadata } from "next";
import { AdminRatesScreen } from "@/components/admin/AdminRatesScreen";

export const metadata: Metadata = {
  title: "Rate card",
  robots: { index: false, follow: false },
};

export default function RatesPage() {
  return <AdminRatesScreen />;
}
