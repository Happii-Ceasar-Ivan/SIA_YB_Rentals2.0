import type { Metadata } from "next";
import { AccountProfileScreen } from "@/components/account/AccountScreens";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false },
};
export default function AccountPage() {
  return <AccountProfileScreen />;
}
