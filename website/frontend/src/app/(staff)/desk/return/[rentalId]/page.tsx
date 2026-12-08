import type { Metadata } from "next";
import { DeskReturnScreen } from "@/components/desk/DeskReturnScreen";

export const metadata: Metadata = {
  title: "Record a return",
  robots: { index: false, follow: false },
};

export default async function ReturnPage({
  params,
}: {
  params: Promise<{ rentalId: string }>;
}) {
  return <DeskReturnScreen rentalId={(await params).rentalId} />;
}
