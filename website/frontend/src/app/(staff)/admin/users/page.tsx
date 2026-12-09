import type { Metadata } from "next";
import { UsersScreen } from "@/components/admin/UsersScreen";

export const metadata: Metadata = {
  title: "Staff accounts",
  robots: { index: false, follow: false },
};

export default function UsersPage() {
  return <UsersScreen />;
}
