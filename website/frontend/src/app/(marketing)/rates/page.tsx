import type { Metadata } from "next";
import { RatesContent } from "@/components/policy/RatesContent";

export const metadata: Metadata = {
  title: "Rates and policies",
  description:
    "Daily rates, licence and payment rules, cancellation, late return charges and drop-off at another YB Rental branch.",
};

export default function RatesPage() {
  return <RatesContent />;
}
