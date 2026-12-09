import type { Metadata } from "next";
import { PasswordResetEntryScreen } from "@/components/you/PasswordResetScreens";

export const metadata: Metadata = {
  title: "Reset password",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function ResetPasswordPage() {
  return <PasswordResetEntryScreen />;
}
