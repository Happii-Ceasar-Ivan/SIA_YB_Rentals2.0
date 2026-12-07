import type { Metadata } from "next";
import { BookingsScreen } from "@/components/account/AccountScreens";

export const metadata: Metadata = {
  title: "My bookings",
  robots: { index: false, follow: false },
};

export default function BookingsPage() {
  return <BookingsScreen />;
}
