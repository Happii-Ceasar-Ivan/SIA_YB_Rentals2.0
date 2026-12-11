import type { Metadata } from "next";
import { DeletedScreen } from "@/components/account/DeletedScreen";

export const metadata: Metadata = {
  title: "Account deleted",
  robots: { index: false, follow: false },
};
export default function AccountDeletedPage() {
  return <DeletedScreen />;
}
