import type { Metadata } from "next";
import { DlqScreen } from "@/components/admin/DlqScreen";

export const metadata: Metadata = {
  title: "Dead letters",
  robots: { index: false, follow: false },
};

export default function DlqPage() {
  return <DlqScreen />;
}
