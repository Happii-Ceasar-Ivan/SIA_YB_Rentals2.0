import type { Metadata } from "next";
import { DeskFindScreen } from "@/components/desk/DeskFindScreen";

export const metadata: Metadata = {
  title: "Find a booking",
  robots: { index: false, follow: false },
};

export default function FindBookingPage() {
  return <DeskFindScreen />;
}
