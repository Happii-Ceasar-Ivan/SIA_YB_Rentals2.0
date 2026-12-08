import type { Metadata } from "next";
import { DeskReleaseScreen } from "@/components/desk/DeskReleaseScreen";

export const metadata: Metadata = {
  title: "Release vehicle",
  robots: { index: false, follow: false },
};

export default async function ReleasePage({
  params,
}: {
  params: Promise<{ rentalId: string }>;
}) {
  return <DeskReleaseScreen rentalId={(await params).rentalId} />;
}
