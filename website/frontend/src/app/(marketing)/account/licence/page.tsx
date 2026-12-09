import type { Metadata } from "next";
import { LicenceAccountScreen } from "@/components/account/AccountScreens";

export const metadata: Metadata = {
  title: "Your driver’s licence",
  robots: { index: false, follow: false },
};
export default function LicencePage() {
  return <LicenceAccountScreen />;
}
