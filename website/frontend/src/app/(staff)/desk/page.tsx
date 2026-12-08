import type { Metadata } from "next";
import { DeskTodayScreen } from "@/components/desk/DeskTodayScreen";

export const metadata: Metadata = {
  title: "Branch desk",
  robots: { index: false, follow: false },
};

export default function DeskPage() {
  return <DeskTodayScreen />;
}
