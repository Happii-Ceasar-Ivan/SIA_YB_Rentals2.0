import type { Metadata } from "next";
import { BookingDetailScreen } from "@/components/account/AccountScreens";

export const metadata: Metadata = {
  title: "Booking details",
  robots: { index: false, follow: false },
};

export default async function BookingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <BookingDetailScreen id={(await params).id} />;
}
