import type { Metadata } from "next";
import { DeskLicenceQueueScreen } from "@/components/desk/DeskLicenceQueueScreen";

export const metadata: Metadata = {
  title: "Licence queue",
  robots: { index: false, follow: false },
};

export default function LicenceQueuePage() {
  return <DeskLicenceQueueScreen />;
}
