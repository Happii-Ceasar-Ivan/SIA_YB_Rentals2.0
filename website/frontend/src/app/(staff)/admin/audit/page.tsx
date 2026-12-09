import type { Metadata } from "next";
import { AuditScreen } from "@/components/admin/AuditScreen";

export const metadata: Metadata = {
  title: "Audit log",
  robots: { index: false, follow: false },
};

export default function AuditPage() {
  return <AuditScreen />;
}
