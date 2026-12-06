import type { Metadata } from "next";
import { DoneScreen } from "@/components/booking/DoneScreen";

export const metadata: Metadata = {
  title: "Your booking",
  robots: { index: false, follow: false },
};

export default async function DonePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <DoneScreen id={(await params).id} />;
}
