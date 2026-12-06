import type { Metadata } from "next";
import { PayScreen } from "@/components/booking/PayScreen";

export const metadata: Metadata = {
  title: "Pay for your booking",
  robots: { index: false, follow: false },
};

// The reservation id is the only input; the screen asks the server for everything else.
export default async function PayPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <PayScreen id={(await params).id} />;
}
